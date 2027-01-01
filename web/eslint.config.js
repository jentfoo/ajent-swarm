import eslint from '@eslint/js'
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'
import boundaries from 'eslint-plugin-boundaries'

// Folder-level import DAG. Module-level cycles are madge's job (`pnpm cycles`);
// this table governs which layers may import which. The only tolerated
// two-way pair is hooks <-> providers. Test files are exempt.
const layer = (self, above) => [self, ...above, 'state', 'stream', 'api', 'lib', 'support']
const belowSession = ['hooks', 'providers', 'ui', 'primitives']

// one allow policy: `type` may import itself, the layers above it, and the
// shared lower layers
const policy = (type, above) => ({
  from: { element: { type } },
  allow: layer(type, above).map((t) => ({ to: { element: { type: t } } })),
})
const everything = [
  'lib',
  'api',
  'state',
  'stream',
  'primitives',
  'ui',
  'hooks',
  'providers',
  'session',
  'workspace',
  'jobs',
  'shell',
  'screens',
  'mobile',
  'support',
  'root',
]

// ui, hooks and providers sit just above the primitives folder: same allow
// policy with the shared React primitives added
const belowUi = (type, above) => policy(type, ['primitives', ...above])

export default tseslint.config(
  { ignores: ['node_modules', '../pkg/web/dist'] },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: { boundaries },
    settings: {
      // the resolver the boundaries plugin reads local dependencies through
      'import/resolver': { typescript: { alwaysTryTypes: true } },
      'boundaries/elements': [
        { type: 'lib', pattern: 'src/lib/**' },
        { type: 'api', pattern: 'src/api/**' },
        { type: 'state', pattern: 'src/state/**' },
        { type: 'stream', pattern: 'src/stream/**' },
        // the shared React primitives, ui and every domain hook build on;
        // matched before the hooks folder that contains them
        { type: 'primitives', pattern: 'src/hooks/primitives/**' },
        { type: 'ui', pattern: 'src/ui/**' },
        { type: 'hooks', pattern: 'src/hooks/**' },
        { type: 'providers', pattern: 'src/providers/**' },
        { type: 'session', pattern: 'src/session/**' },
        { type: 'workspace', pattern: 'src/workspace/**' },
        { type: 'jobs', pattern: 'src/jobs/**' },
        { type: 'shell', pattern: 'src/shell/**' },
        { type: 'screens', pattern: 'src/screens/**' },
        { type: 'mobile', pattern: 'src/mobile/**' },
        { type: 'support', pattern: 'src/test/**' },
        // last: bare files directly under src (App, AuthGate, main, ...)
        { type: 'root', pattern: 'src/*' },
      ],
    },
    rules: {
      'boundaries/dependencies': [
        'error',
        {
          default: 'disallow',
          policies: [
            {
              from: { element: { type: 'lib' } },
              allow: [
                { to: { element: { type: 'lib' } } },
                { to: { element: { type: 'support' } } },
              ],
            },
            {
              from: { element: { type: 'api' } },
              allow: [
                { to: { element: { type: 'api' } } },
                { to: { element: { type: 'lib' } } },
                { to: { element: { type: 'support' } } },
              ],
            },
            {
              from: { element: { type: 'state' } },
              allow: [
                { to: { element: { type: 'state' } } },
                { to: { element: { type: 'api' } } },
                { to: { element: { type: 'lib' } } },
                { to: { element: { type: 'support' } } },
              ],
            },
            policy('stream', []),
            // the primitives folder itself imports React and the layers below only
            policy('primitives', []),
            belowUi('ui', []),
            belowUi('hooks', ['providers', 'ui']),
            belowUi('providers', ['hooks', 'ui']),
            policy('session', belowSession),
            policy('workspace', ['session', ...belowSession]),
            policy('jobs', ['session', ...belowSession]),
            policy('shell', ['workspace', 'session', ...belowSession]),
            policy('screens', ['shell', 'jobs', 'workspace', 'session', ...belowSession]),
            policy('mobile', ['screens', 'shell', 'jobs', 'workspace', 'session', ...belowSession]),
            // support (src/test) and root files may import anything
            {
              from: [{ element: { type: 'support' } }, { element: { type: 'root' } }],
              allow: everything.map((t) => ({ to: { element: { type: t } } })),
            },
          ],
        },
      ],
      'boundaries/no-unknown-dependencies': 'error',
    },
  },
  {
    files: ['src/**/*.test.{ts,tsx}'],
    rules: {
      'boundaries/dependencies': 'off',
      'boundaries/no-unknown-dependencies': 'off',
    },
  },
)
