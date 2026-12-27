//! Structures, whole DBs, arrays of structures and multi-dimension arrays:
//! one symbol that stands for many variables (a [`Group`]).

use crate::browse::array_indexes;
use crate::client::Client;
use crate::error::{Error, Result};
use crate::msg::ItemAddress;
use crate::plcvalue::Tag;
use crate::softdt::*;
use crate::typeinfo::Vartype;

/// The most variables (request items) one symbol can stand for.
pub const MAX_GROUP: usize = 10_000;

/// The most nodes of a [`Shape`]: also counts structures without members.
const MAX_NODES: usize = 100_000;

const MAX_DEPTH: usize = 32;

/// How the variables of a [`Group`] nest. A leaf is an index in `Group::tags`.
#[derive(Debug, Clone, PartialEq)]
pub enum Shape {
    Leaf(usize),
    Struct(Vec<(String, Shape)>),
    Array(Vec<Shape>),
}

/// A symbol with members: a structure, a whole DB or an array that the PLC
/// does not give in one item.
#[derive(Debug, Clone, PartialEq)]
pub struct Group {
    pub name: String,
    pub tags: Vec<Tag>,
    pub shape: Shape,
}

/// A resolved symbol.
#[derive(Debug, Clone, PartialEq)]
pub enum Symbol {
    Tag(Tag),
    Group(Group),
}

/// What the expansion of one symbol gives and how much it did.
#[derive(Default)]
struct Expansion {
    tags: Vec<Tag>,
    nodes: usize,
}

impl Expansion {
    fn node(&mut self, name: &str) -> Result<()> {
        self.nodes += 1;
        if self.nodes > MAX_NODES {
            return Err(too_big(name));
        }
        Ok(())
    }

    fn leaf(&mut self, t: Tag) -> Result<Shape> {
        self.node(&t.name)?;
        if self.tags.len() >= MAX_GROUP {
            return Err(too_big(&t.name));
        }
        self.tags.push(t);
        Ok(Shape::Leaf(self.tags.len() - 1))
    }
}

/// Types with an own array as wire value: the PLC does not give an array of
/// them in one item that can be decoded.
fn needs_single_items(sdt: u8) -> bool {
    matches!(sdt, SDT_STRING | SDT_WSTRING | SDT_DATE_AND_TIME | SDT_DTL | SDT_POINTER | SDT_ANY | SDT_REMOTE)
}

/// True when a whole array of this element is a [`Group`], not one item.
pub(crate) fn array_is_group(e: &Vartype) -> bool {
    e.offset.is_mdim() || e.offset.has_relation() || needs_single_items(e.softdatatype)
}

/// The tag of one variable.
pub(crate) fn leaf_tag(e: &Vartype, name: &str, addr: ItemAddress, whole: bool) -> Tag {
    let mut t = Tag { name: name.to_string(), addr, softdatatype: e.softdatatype, array: whole, ..Default::default() };
    if whole {
        t.count = e.offset.count;
    }
    if e.softdatatype == SDT_STRING || e.softdatatype == SDT_WSTRING {
        t.max_len = e.offset.string_max();
    }
    t
}

/// Nests a flat list (last index fastest) by the counts of the dimensions, in
/// written order.
fn nest(flat: Vec<Shape>, counts: &[usize]) -> Shape {
    if counts.len() <= 1 {
        return Shape::Array(flat);
    }
    let size = counts[1..].iter().product::<usize>().max(1);
    let mut out = Vec::new();
    let mut it = flat.into_iter().peekable();
    while it.peek().is_some() {
        out.push(nest(it.by_ref().take(size).collect(), &counts[1..]));
    }
    Shape::Array(out)
}

impl Client {
    /// The members of the type `tirid` (a structure or a DB) at `addr`.
    pub(crate) fn group_struct(&self, tirid: u32, name: &str, addr: &ItemAddress) -> Result<Group> {
        let mut x = Expansion::default();
        let shape = self.members(tirid, name, addr, 0, &mut x)?;
        Ok(Group { name: name.to_string(), tags: x.tags, shape })
    }

    /// Every element of the array `e` at `addr`.
    pub(crate) fn group_array(&self, e: &Vartype, name: &str, addr: &ItemAddress) -> Result<Group> {
        let mut x = Expansion::default();
        let shape = self.elements(e, name, addr, 0, &mut x)?;
        Ok(Group { name: name.to_string(), tags: x.tags, shape })
    }

    fn members(&self, tirid: u32, name: &str, addr: &ItemAddress, depth: usize, x: &mut Expansion) -> Result<Shape> {
        x.node(name)?;
        if depth > MAX_DEPTH {
            return Err(Error::proto(format!("{name}: too many levels")));
        }
        let ti = self.type_info(tirid)?;
        let mut out = Vec::new();
        for (i, e) in ti.vartypes.iter().flat_map(|v| v.elems.iter()).enumerate() {
            let member = ti.varnames.get(i).cloned().unwrap_or_else(|| format!("lid{}", e.lid));
            let full = format!("{name}.{member}");
            let a = addr.child(e.lid);
            let o = &e.offset;
            let s = if (o.is_1dim() || o.is_mdim()) && array_is_group(e) {
                self.elements(e, &full, &a, depth, x)?
            } else if o.has_relation() && e.softdatatype != SDT_DTL {
                self.members(o.relation_id, &full, &a, depth + 1, x)?
            } else {
                x.leaf(leaf_tag(e, &full, a, o.is_1dim()))?
            };
            out.push((member, s));
        }
        Ok(Shape::Struct(out))
    }

    fn elements(&self, e: &Vartype, name: &str, addr: &ItemAddress, depth: usize, x: &mut Expansion) -> Result<Shape> {
        x.node(name)?;
        let o = &e.offset;
        if o.count as usize > MAX_GROUP {
            return Err(too_big(name));
        }
        // written order: the last dimension is the fastest
        let counts: Vec<usize> = if o.is_mdim() { (0..o.dims()).rev().map(|d| o.m_count[d] as usize).collect() } else { Vec::new() };
        if o.is_mdim() {
            let product = counts.iter().try_fold(1usize, |p, c| p.checked_mul(*c));
            if counts.contains(&0) || product != Some(o.count as usize) {
                return Err(Error::proto(format!("{name}: the dimensions {counts:?} do not agree with {} elements", o.count)));
            }
        }
        let (names, ids) = array_indexes(o, e.softdatatype);
        let mut flat = Vec::with_capacity(names.len());
        for (n, id) in names.iter().zip(ids) {
            let full = format!("{name}{n}");
            let a = addr.child(id);
            flat.push(if o.has_relation() && e.softdatatype != SDT_DTL {
                // the extra 1 is between the index and the member LID
                self.members(o.relation_id, &full, &a.child(1), depth + 1, x)?
            } else {
                x.leaf(leaf_tag(e, &full, a, false))?
            });
        }
        Ok(nest(flat, &counts))
    }
}

fn too_big(name: &str) -> Error {
    Error::proto(format!("{name}: more than {MAX_GROUP} variables, use its members"))
}
