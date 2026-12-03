// ESLint 9 mit Flat Config (seit 03.12.2026, vorher .eslintrc.cjs), Aufbau wie im Lifemanager.
const tseslint = require('@electron-toolkit/eslint-config-ts')
const reactHooks = require('eslint-plugin-react-hooks')

module.exports = tseslint.config(
  { ignores: ['out', 'dist', 'dist-builder', 'node_modules', 'ios', 'resources', '**/*.{js,cjs,mjs}'] },
  // ESLint 9 meldet ungenutzte eslint-disable-Kommentare von selbst; das war vorher aus
  { linterOptions: { reportUnusedDisableDirectives: 'off' } },
  { files: ['**/*.{ts,tsx}'], extends: [tseslint.configs.recommended] },
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      // Regeln-der-Hooks als Fehler; fehlende Abhängigkeiten nur als Hinweis (viele bewusst weggelassen)
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'off',
      // Diese App nutzt `any` und implizite Return-Types bewusst pragmatisch (z.B. IPC-Payloads) —
      // beide Regeln wären hier reine Stil-Erzwingung ohne Bug-Nutzen, siehe docs/audit-2026-08-31.md #15.
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/explicit-function-return-type': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }]
    }
  }
)
