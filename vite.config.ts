import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

const COLOR_MIX_RGB: Record<string, string> = {
  'var(--color-black)': '0,0,0',
  'var(--color-white)': '255,255,255',
  'var(--color-red-500)': '239,68,68',
  'var(--color-red-400)': '248,113,113',
  'var(--color-red-300)': '252,165,165',
};

function unwrapCssAtRules(css: string, shouldUnwrap: (prelude: string) => boolean): string {
  let out = '';
  let i = 0;
  while (i < css.length) {
    if (css[i] === '@') {
      const semi = css.indexOf(';', i);
      const brace = css.indexOf('{', i);
      if (brace !== -1 && (semi === -1 || brace < semi)) {
        const prelude = css.slice(i, brace).trim();
        let depth = 0;
        let j = brace;
        while (j < css.length) {
          if (css[j] === '{') depth++;
          else if (css[j] === '}') {
            depth--;
            if (depth === 0) break;
          }
          j++;
        }
        if (depth === 0) {
          const inner = css.slice(brace + 1, j);
          if (shouldUnwrap(prelude)) {
            out += unwrapCssAtRules(inner, shouldUnwrap);
          } else {
            out += css.slice(i, brace + 1) + unwrapCssAtRules(inner, shouldUnwrap) + '}';
          }
          i = j + 1;
          continue;
        }
      } else if (semi !== -1 && shouldUnwrap(css.slice(i, semi).trim())) {
        i = semi + 1;
        continue;
      }
    }
    out += css[i];
    i++;
  }
  return out;
}

function makeCssTvCompatible(rawCss: string): string {
  // 1) Unwrap @layer & Tailwind v4 @supports blocks so older Android TV WebViews (Chromium < 99/111) parse all styles.
  let css = unwrapCssAtRules(rawCss, (prelude) => {
    const compact = prelude.replace(/\s+/g, '');
    return (
      prelude.startsWith('@layer') ||
      compact.includes('@supports(color:color-mix(') ||
      compact.includes('color:rgb(fromredrgb)') ||
      compact.includes('not((-webkit-appearance:-apple-pay-button))')
    );
  });

  // 2) Replace Tailwind v4 color-mix(in oklab, var(--color-...) X%, transparent) with universal rgba(...)
  css = css.replace(
    /color-mix\(in oklab,\s*(var\(--color-[a-z0-9-]+\))\s*([0-9.]+)%,\s*transparent\)/gi,
    (match, token: string, pct: string) => {
      const rgb = COLOR_MIX_RGB[token.toLowerCase()];
      if (!rgb) return match;
      const alpha = Math.max(0, Math.min(1, Number(pct) / 100));
      return `rgba(${rgb},${Number(alpha.toFixed(3))})`;
    }
  );
  css = css.replace(
    /color-mix\(in oklab,\s*currentcolor\s*50%,\s*transparent\)/gi,
    'rgba(161,161,170,0.75)'
  );

  // 3) Replace oklch red variables with universal hex fallbacks (handles optional whitespace after colon)
  css = css
    .replace(/--color-red-300:\s*oklch\([^)]+\)/gi, '--color-red-300: #fca5a5')
    .replace(/--color-red-400:\s*oklch\([^)]+\)/gi, '--color-red-400: #f87171')
    .replace(/--color-red-500:\s*oklch\([^)]+\)/gi, '--color-red-500: #ef4444');

  // 4) Strip "in oklab" from gradients so dark fade overlays work on older Android TV WebViews
  css = css.replace(/\s+in\s+oklab\b/gi, '');

  // 5) Provide universal fallbacks for 100dvh and inset shorthand on older Android TV WebViews
  css = css
    .replace(/((?:min-|max-)?height):\s*100dvh/gi, '$1: 100vh; $1: 100dvh')
    .replace(/\binset:\s*0(?=[;}\s])/gi, 'top: 0; right: 0; bottom: 0; left: 0; inset: 0')
    .replace(/\binset-inline:\s*0(?=[;}\s])/gi, 'right: 0; left: 0; inset-inline: 0');

  return css;
}

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Ensures Tailwind v4 CSS works on older Android TV WebViews (no @layer / color-mix / oklch drops).
      {
        name: 'tv-compatible-css',
        apply: 'build',
        generateBundle(_options, bundle): void {
          for (const asset of Object.values(bundle)) {
            if (asset.type === 'asset' && asset.fileName.endsWith('.css')) {
              const source = typeof asset.source === 'string' ? asset.source : Buffer.from(asset.source).toString('utf8');
              asset.source = makeCssTvCompatible(source);
            }
          }
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
