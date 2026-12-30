import { builtinModules } from 'node:module'
import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import { liveAssistantLintConfigs } from './eslint.live-assistant.mjs'
import { jobFinderLintConfigs } from './eslint.job-finder.mjs'

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const escapeSelectorRegex = (pattern) => pattern.replace(/\//g, '\\/')

const bareNodeBuiltinRoots = [
  ...new Set(
    builtinModules
      .filter((name) => !name.startsWith('node:'))
      .map((name) => name.split('/')[0])
  )
].sort()

const bareNodeBuiltinPattern = `^(?:${bareNodeBuiltinRoots.map(escapeRegex).join('|')})(?:/.*)?$`

const rendererRestrictedWorkspacePackages = [
  '@nestor/db',
  '@nestor/browser-agent',
  '@nestor/browser-runtime',
  '@nestor/agent-runtime',
  '@nestor/ai-providers',
  '@nestor/os-integration'
]

const rendererRestrictedJobFinderPattern =
  '^@nestor/job-finder(?:/(?!resume-identity$|resume-record-identity$).*)?$'

const rendererRestrictedSpecifierRegex = [
  '^electron$',
  '^node:',
  bareNodeBuiltinPattern,
  '(?:^|/)(?:main|preload)/',
  `^(?:${rendererRestrictedWorkspacePackages.map(escapeRegex).join('|')})(?:/.*)?$`,
  rendererRestrictedJobFinderPattern
].join('|')

const rendererRestrictedSelectorRegex = `/${escapeSelectorRegex(rendererRestrictedSpecifierRegex)}/`

const agentRuntimeRestrictedWorkspacePackages = [
  '@nestor/db',
  '@nestor/job-finder',
  '@nestor/browser-agent',
  '@nestor/browser-runtime',
  '@nestor/ai-providers',
  '@nestor/os-integration'
]

const disableTypeCheckedConfigs = Array.isArray(tseslint.configs.disableTypeChecked)
  ? tseslint.configs.disableTypeChecked
  : [tseslint.configs.disableTypeChecked]

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/out/**',
      '**/out-current/**',
      '**/release/**',
      '**/coverage/**',
      '**/.tmp/**',
      '**/.vite/**',
      '**/test-artifacts/**',
      '**/evidence-*/**',
      '**/playwright-report/**',
      '.turbo/**'
    ]
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  ...disableTypeCheckedConfigs.map((config) => ({
    ...config,
    files: ['**/*.{js,mjs,cjs}']
  })),
  {
    files: [
      'apps/desktop/scripts/**',
      'apps/desktop/test-fixtures/**',
      'packages/ai-evals/scripts/**',
      'scripts/**'
    ],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser
      }
    }
  },
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ['vitest.config.ts'],
          defaultProject: 'tsconfig.base.json'
        },
        tsconfigRootDir: import.meta.dirname
      }
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-floating-promises': 'error'
    }
  },
  {
    files: ['apps/desktop/src/renderer/src/**/*.{ts,tsx}'],
    ignores: [
      '**/*.test.{ts,tsx}',
      '**/*.spec.{ts,tsx}',
      '**/test-helpers*',
      '**/test-helpers/**'
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'electron',
              message:
                'Renderer code must talk to Electron main only through the typed preload bridge.'
            }
          ],
          patterns: [
            {
              regex: '^node:',
              message: 'Renderer code must not import Node.js built-in modules.'
            },
            {
              regex: bareNodeBuiltinPattern,
              message: 'Renderer code must not import Node.js built-in modules.'
            },
            {
              group: ['**/main/**', '**/preload/**'],
              message:
                'Renderer code must not import from main or preload directly; use the typed preload bridge.'
            },
            {
              group: rendererRestrictedWorkspacePackages.flatMap((pkg) => [
                pkg,
                `${pkg}/*`
              ]),
              message:
                'Renderer code must not import backend or runtime workspace packages directly.'
            },
            {
              regex: rendererRestrictedJobFinderPattern,
              message:
                'Renderer code may only import @nestor/job-finder/resume-identity or @nestor/job-finder/resume-record-identity from @nestor/job-finder.'
            }
          ]
        }
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: `ImportExpression[source.type='Literal'][source.value=${rendererRestrictedSelectorRegex}]`,
          message:
            'Renderer code must not dynamically import restricted Electron, Node.js, main/preload, or backend workspace modules.'
        },
        {
          selector: `ImportExpression[source.type='TemplateLiteral'][source.expressions.length=0][source.quasis.0.value.cooked=${rendererRestrictedSelectorRegex}]`,
          message:
            'Renderer code must not dynamically import restricted Electron, Node.js, main/preload, or backend workspace modules.'
        },
        {
          selector: `CallExpression[callee.name='require'][arguments.0.type='Literal'][arguments.0.value=${rendererRestrictedSelectorRegex}]`,
          message:
            'Renderer code must not require() restricted Electron, Node.js, main/preload, or backend workspace modules.'
        },
        {
          selector: `CallExpression[callee.name='require'][arguments.0.type='TemplateLiteral'][arguments.0.expressions.length=0][arguments.0.quasis.0.value.cooked=${rendererRestrictedSelectorRegex}]`,
          message:
            'Renderer code must not require() restricted Electron, Node.js, main/preload, or backend workspace modules.'
        }
      ]
    }
  },
  {
    files: ['apps/desktop/src/main/**/*.{ts,tsx}'],
    ignores: ['**/*.test.{ts,tsx}', '**/*.spec.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@nestor/browser-agent', '@nestor/browser-agent/*'],
              message:
                'Desktop main code must not depend on @nestor/browser-agent internals directly.'
            }
          ]
        }
      ]
    }
  },
  {
    files: ['packages/agent-runtime/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'electron',
              message:
                '@nestor/agent-runtime must stay product-neutral and must not import electron.'
            }
          ],
          patterns: [
            {
              group: agentRuntimeRestrictedWorkspacePackages.flatMap((pkg) => [
                pkg,
                `${pkg}/*`
              ]),
              message:
                '@nestor/agent-runtime must stay product-neutral and must not import domain, browser, provider, DB, or OS integration packages.'
            }
          ]
        }
      ]
    }
  },
  ...liveAssistantLintConfigs,
  ...jobFinderLintConfigs
)
