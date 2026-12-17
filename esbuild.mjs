import * as esbuild from 'esbuild';

const watch = process.argv.includes('--watch');
const ctx = await esbuild.context({
  entryPoints: ['src/extension.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: 'dist/extension.js',
  external: ['vscode'],
  sourcemap: watch,
  minify: !watch,
  logLevel: 'info',
  // El SDK es ESM y usa import.meta.url; en CJS lo sustituimos por la URL del bundle.
  define: { 'import.meta.url': '__importMetaUrl' },
  banner: { js: "const __importMetaUrl = require('url').pathToFileURL(__filename).href;" },
});
// Puente MCP stdio → HTTP que lanzan Gemini y Mistral (un script aparte, sin dependencias).
const bridge = await esbuild.context({
  entryPoints: ['src/delegate/bridge.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: 'dist/mcp-bridge.js',
  minify: !watch,
  logLevel: 'info',
});
if (watch) { await ctx.watch(); await bridge.watch(); }
else { await ctx.rebuild(); await ctx.dispose(); await bridge.rebuild(); await bridge.dispose(); }
