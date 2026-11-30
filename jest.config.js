// Jest Configuration
const nextJest = require('next/jest')

const createJestConfig = nextJest({
  // Provide the path to your Next.js app to load next.config.js and .env files in your test environment
  dir: './',
})

// These suites render or exercise the real clinical packs and FHIR adapter.
// Other CDSS transport, route, history, and utility suites run on public builds.
const careIntegrationSuites = [
  'ClinicalDecisionSupportView.test.tsx',
  'EvidenceTablePanel.test.tsx',
  'HeartFailureVisitFlow.test.tsx',
  'LiveFeature.test.tsx',
  'NhiTable1Panel-ai.test.tsx',
  'af-visit-flow.test.tsx',
  'af-weight-entry.test.tsx',
  'cdss-carry-forward.test.ts',
  'cdss-sections.test.tsx',
  'clinic-vitals-wiring.test.tsx',
  'decision-summary-ordering.test.ts',
  'dev-extra-pack-registry.test.ts',
  'display-heuristics.test.tsx',
  'evidence-profile-wiring.test.tsx',
  'heart-failure-board-surfaces.test.tsx',
  'heart-failure-board.test.tsx',
  'heart-failure-visit-flow.test.ts',
  'hf-diagnosis-confirmation.test.tsx',
  'hf-english-summary-copy.test.tsx',
  'hf-first-question.test.tsx',
  'hf-flow-carried.test.tsx',
  'hf-follow-up.test.tsx',
  'hf-record-metric-editing.test.tsx',
  'hf-task-decisions.test.tsx',
  'hospital-medication-exposure.test.ts',
  'hospital-medication-profile.test.tsx',
  'layout-preference.store.test.ts',
  'lipid-sections.test.tsx',
  'nhi-lipid-diabetes-therapy.test.tsx',
  'package-wiring.test.ts',
  'patient-answer-backing.test.ts',
  'pending-measurement-tombstones.test.ts',
  'phenotype-gate-wiring.test.tsx',
  'pilot-pack-registry.test.ts',
  'rationale-copy-text.test.ts',
  'record-variant-cdss-truth-state.test.ts',
  'record-variant-visit-scores.test.ts',
  'sign-answers.test.tsx',
  'summary-missing-input-groups.test.tsx',
  'unresolved-medication-inventory.test.ts',
  'versioned-fullurl-record-variants.test.ts',
  'visit/af-coded-valve.pack.test.ts',
  'visit/book-asks-carried.test.tsx',
  'visit/book-asks-measure.test.tsx',
  'visit/book-decision-controls.test.tsx',
  'visit/cad-host.test.tsx',
  'visit/scenario-harness.test.ts',
  'visit/visit-answers.store.test.ts',
  'visit/visit-asks-provenance.test.tsx',
  'visit/visit-book-chapters.test.ts',
  'visit/visit-book-decisions.test.tsx',
  'visit/visit-book-layout.test.tsx',
  'visit/visit-calculators.test.tsx',
  'visit/visit-decision-state.parity.test.ts',
  'visit/visit-decisions.test.ts',
  'visit/visit-map-wiring.test.tsx',
  'visit/visit-queue.parity.test.ts',
  'visit/visit-scenarios.pack.test.tsx',
  'visit/visit-summary.parity.test.ts',
]

// Add any custom config to be passed to Jest
const customJestConfig = {
  setupFilesAfterEnv: ['<rootDir>/__tests__/setup.ts'],
  testEnvironment: 'jest-environment-jsdom',
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/$1',
  },
  testMatch: [
    '**/__tests__/**/*.test.ts',
    '**/__tests__/**/*.test.tsx',
  ],
  // Jest must transform ESM entrypoints used by the AI providers and by
  // react-markdown's unified/remark/micromark dependency tree.
  transformIgnorePatterns: [
    '/node_modules/(?!(' + [
      'ai',
      '@ai-sdk/[^/]+',
      '@openrouter/ai-sdk-provider',
      '@workflow/serde',
      'zod',
      'parse5',
      'entities',
      'react-markdown',
      'remark-.*',
      'rehype-.*',
      'mdast-util-.*',
      'micromark.*',
      'hast-util-.*',
      'unist-util-.*',
      'unified',
      'vfile.*',
      'bail',
      'ccount',
      'character-entities.*',
      'comma-separated-tokens',
      'decode-named-character-reference',
      'devlop',
      'escape-string-regexp',
      'estree-util-is-identifier-name',
      'html-url-attributes',
      'is-plain-obj',
      'longest-streak',
      'markdown-table',
      'property-information',
      'space-separated-tokens',
      'stringify-entities',
      'trim-lines',
      'trough',
      'web-namespaces',
      'zwitch',
      '@ungap/structured-clone',
    ].join('|') + ')/)',
    '^.+\\.module\\.(css|sass|scss)$',
  ],
  // A standalone Next.js build contains another copy of the root package.json.
  modulePathIgnorePatterns: ['<rootDir>/\\.next/'],
  // Without this, stale copies under .claude/worktrees/ get picked up and fail the run
  testPathIgnorePatterns: [
    '/node_modules/',
    '<rootDir>/.claude/',
    '<rootDir>/out/',
    '<rootDir>/coverage/',
  ],
  collectCoverageFrom: [
    'src/**/*.{ts,tsx}',
    'features/**/*.{ts,tsx}',
    '!**/*.d.ts',
    '!**/node_modules/**',
    '!**/.next/**',
    '!**/coverage/**',
    '!**/dist/**',
  ],
  // Ratchet: floors sit just below current coverage (~25% lines, 2026-06) so the
  // gate fails on regressions; raise them as coverage grows toward the 70% goal.
  coverageThreshold: {
    global: {
      branches: 18,
      functions: 21,
      lines: 23,
      statements: 23,
    },
  },
}

// createJestConfig is exported this way to ensure that next/jest can load the Next.js config which is async.
// next/jest overwrites transformIgnorePatterns with its own list, so ours has to
// be re-applied on the resolved config (documented Next.js workaround).
module.exports = async () => {
  const config = await createJestConfig(customJestConfig)()
  const { optionalBuildConfig } = await import('./scripts/optional-build-config.mjs')
  const { detectOptionalPackages } = await import('./scripts/optional-package-state.mjs')
  const state = detectOptionalPackages(__dirname)
  const optional = optionalBuildConfig(__dirname, { state })

  // Mixed suites still test public inputs and exercise private integration
  // assertions when the same entrypoints used by the build resolve.
  process.env.TEST_OPTIONAL_CARE = state.care ? 'installed' : 'missing'
  process.env.TEST_OPTIONAL_EDUCATION = state.education ? 'installed' : 'missing'
  const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  config.testPathIgnorePatterns = [...config.testPathIgnorePatterns]
  if (!state.care) {
    config.testPathIgnorePatterns.push(...careIntegrationSuites.map(file =>
      '<rootDir>/__tests__/features/clinical-decision-support/' + escape(file) + '$',
    ))
  }
  if (!state.education) {
    config.testPathIgnorePatterns.push('<rootDir>/features/personalized-education/__tests__/')
  }
  try {
    require.resolve('@voho0000/personalization-sdk')
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error
    config.testPathIgnorePatterns.push('<rootDir>/__tests__/packages/personalization-sdk/')
  }
  config.moduleNameMapper = {
    ...Object.fromEntries(Object.entries(optional.aliases).map(([name, file]) => [`^${escape(name)}$`, `<rootDir>/${file}`])),
    ...config.moduleNameMapper,
  }
  config.transformIgnorePatterns = customJestConfig.transformIgnorePatterns
  return config
}
