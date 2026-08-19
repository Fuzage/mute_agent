/** esbuild 打包：renderer/pet-src.js -> renderer/pet.js（IIFE，浏览器可直接 <script> 引入） */
const esbuild = require('esbuild');

esbuild.build({
  entryPoints: ['renderer/pet-src.js'],
  outfile: 'renderer/pet.js',
  bundle: true,
  format: 'iife',
  target: ['chrome120'],
  platform: 'browser',
  legalComments: 'none',
  logLevel: 'info',
}).catch(() => process.exit(1));
