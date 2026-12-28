import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';
import starlightImageZoom from 'starlight-image-zoom';
import starlightLinksValidator from 'starlight-links-validator';

const repo = 'https://github.com/oriolrius/node-red-contrib-s7-rust';

export default defineConfig({
  site: 'https://oriolrius.github.io',
  base: '/node-red-contrib-s7-rust',
  trailingSlash: 'always',
  integrations: [
    starlight({
      title: 'S7 for Node-RED',
      description: 'Manual of node-red-contrib-s7-rust: read, write and watch Siemens S7 PLCs from Node-RED.',
      logo: { src: './src/assets/logo.svg' },
      favicon: '/favicon.svg',
      social: [
        { icon: 'github', label: 'GitHub', href: repo },
        { icon: 'npm', label: 'npm', href: 'https://www.npmjs.com/package/node-red-contrib-s7-rust' },
      ],
      editLink: { baseUrl: `${repo}/edit/main/site/` },
      lastUpdated: true,
      customCss: ['@fontsource/ubuntu/400.css', '@fontsource/ubuntu/500.css', '@fontsource/ubuntu/700.css', './src/styles/custom.css'],
      components: { Footer: './src/components/Footer.astro' },
      plugins: [starlightImageZoom(), starlightLinksValidator()],
      sidebar: [
        { label: 'Start here', items: ['start/install', 'start/protocols', 'start/quick-start', 'start/examples'] },
        { label: 'Prepare the PLC', items: ['plc/s7-1200-1500', 'plc/s7-300-400', 'plc/logo-s7-200', 'plc/s7-connection'] },
        {
          label: 'Nodes',
          items: ['nodes/endpoint', 'nodes/read', 'nodes/write', 'nodes/watch', 'nodes/alarms', 'nodes/info', 'nodes/bsend-brcv', 'nodes/usend-urcv'],
        },
        {
          label: 'Guides',
          items: ['guides/tag-names', 'guides/structures', 'guides/errors', 'guides/certificate', 'guides/production', 'guides/security', 'guides/migration'],
        },
        {
          label: 'Reference',
          items: ['reference/addresses', 'reference/data-types', 'reference/info-actions', 'reference/error-messages', 'reference/admin-api', 'reference/coverage'],
        },
        { label: 'Help', items: ['help/troubleshooting', 'help/faq', 'help/compatibility', 'help/project'] },
      ],
    }),
  ],
});
