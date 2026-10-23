import antfu from '@antfu/eslint-config'

export default antfu({
  type: 'lib',
  stylistic: {
    indent: 2,
    quotes: 'single',
  },
  typescript: true,
  jsonc: false,
  yaml: false,
  markdown: false,
  ignores: [
    'dist',
    'coverage',
    'node_modules',
  ],
  rules: {
    'no-console': 'off',
    'node/prefer-global/process': 'off',
    'ts/explicit-function-return-type': 'off',
    'e18e/prefer-static-regex': 'off',
  },
})
