import globals from 'globals';
import pluginJs from "@eslint/js";
import turbo from "eslint-plugin-turbo";
import tseslint from "typescript-eslint";
import prettierPlugin from 'eslint-plugin-prettier/recommended'

export default [
  {
    ignores: ['node_modules', 'dist'],
  },
  {
    languageOptions: {
      globals: globals.node, 
      parser: tseslint.parser, 
      parserOptions: {
        project: true,
      },
    },
  },
  turbo.configs['flat/recommended'],
  pluginJs.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/prefer-readonly-parameter-types": "off",
      "@typescript-eslint/no-explicit-any": "warn"
    }
  },
  prettierPlugin
];
