
import { defineConfig } from 'vite'
import { build } from 'vite'
import path from 'path'

// T-708: the Chrome Web Store refuses code that decodes base64. m3u8-parser decodes one thing, the Widevine PSSH of an
// EXT-X-KEY, which Purple never reads: its decoder stays out of the bundle
const PARSER_BASE64 = /^@videojs\/vhs-utils\/es\/decode-b64-to-uint8-array(\.js)?$/;

export const workerConfig = (dev: boolean) => defineConfig({
    root: __dirname,
    resolve: {
        alias: [{ find: PARSER_BASE64, replacement: path.resolve(__dirname, 'src/modules/stream/no-pssh.ts') }],
    },
    define: {
        global: 'self',
    },
    build: {
        rollupOptions: {
            input: {
                app: path.resolve(__dirname, 'src/app.worker.ts'),
            },
            output: {
                entryFileNames: 'app.worker.js',
            },
        },
        minify: 'terser',
        sourcemap: dev,
    },
});

export const pageConfig = (dev: boolean) => defineConfig({
    root: __dirname,
    define: {
        global: 'self',
    },
    build: {
        rollupOptions: {
            input: {
                index: path.resolve(__dirname, 'src/index.ts'),
            },
            output: {
                entryFileNames: 'bundle.js',
            }
        },
        sourcemap: dev
    },
});

export async function buildServiceWorker(dev: boolean) {
    await build(workerConfig(dev));
    await build(pageConfig(dev));
}

// T-701: `bun serviceWorker/build.ts dev` builds with sourcemaps
if (import.meta.main) await buildServiceWorker(process.argv[2] === "dev");
