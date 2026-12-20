import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue2'
import path from 'path'

export default defineConfig({
  base: './',
  plugins: [vue()],
  resolve: {
    extensions: ['.js', '.vue', '.json'],
    alias: {
      '@': path.resolve(__dirname, 'src'),
      config: path.resolve(__dirname, 'src/config'),
      observe: path.resolve(__dirname, 'src/utils/observe')
    }
  },
  build: { outDir: 'dist', assetsDir: 'assets', modulePreload: false, chunkSizeWarningLimit: 2000, target: 'es2019' }
})
