// .env values that are for debug builds only and must never be inlined into a release bundle.
const DEV_ONLY_ENV = ['CLIENT_ASSERTION_CLIENT_ID', 'CLIENT_ASSERTION_PRIVATE_JWK'];

/** Release builds: DEV_ONLY_ENV imports from react-native-dotenv become '' before dotenv inlines them. */
function stripDevOnlyEnv({types: t}) {
  return {
    visitor: {
      ImportDeclaration(path) {
        if (path.node.source.value !== 'react-native-dotenv') return;
        path.get('specifiers').forEach(specifier => {
          const name = specifier.node.imported && specifier.node.imported.name;
          if (!DEV_ONLY_ENV.includes(name)) return;
          const binding = path.scope.getBinding(specifier.node.local.name);
          (binding ? binding.referencePaths : []).forEach(ref =>
            ref.replaceWith(t.stringLiteral('')),
          );
          specifier.remove();
        });
        if (path.node.specifiers.length === 0) path.remove();
      },
    },
  };
}

module.exports = function (api) {
  const isNotInDebugMode = api.env() !== 'development';

  api.cache(true);
  const plugins = [
    [
      'module:react-native-dotenv',
      {
        envName: 'APP_ENV',
        moduleName: 'react-native-dotenv',
        path: '.env',
        blocklist: null,
        allowlist: null,
        safe: false,
        allowUndefined: true,
        verbose: false,
      },
    ],
    ['@babel/plugin-transform-private-methods', {loose: true}],
    [
      'babel-plugin-inline-import',
      {
        extensions: ['.md'],
      },
    ],
    [
      'module-resolver',
      {
        alias: {
          'isomorphic-webcrypto': 'isomorphic-webcrypto/src/react-native',
          'fast-text-encoding': 'fast-text-encoding/text',
          jsonld: '@digitalcredentials/jsonld',
          'jsonld-signatures': '@digitalcredentials/jsonld-signatures',
        },
      },
    ],
  ];
  if (isNotInDebugMode) {
    plugins.push(['transform-remove-console', {exclude: ['error', 'warn']}]);
  }
  return {
    presets: ['babel-preset-expo'],
    plugins,
    presets: [
      ['@babel/preset-env', {targets: {node: 'current'}}],
      '@babel/preset-typescript',
      '@babel/preset-react',
      'module:@react-native/babel-preset',
    ],
    sourceType: 'module',
    plugins: [
      ...(isNotInDebugMode ? [stripDevOnlyEnv] : []),
      [
        'module:react-native-dotenv',
        {
          envName: 'APP_ENV',
          moduleName: 'react-native-dotenv',
          path: '.env',
          blocklist: null,
          allowlist: null,
          safe: false,
          allowUndefined: true,
          verbose: false,
        },
      ],
      [
        'babel-plugin-inline-import',
        {
          extensions: ['.md'],
        },
      ],
      [
        'module-resolver',
        {
          alias: {
            'isomorphic-webcrypto': 'isomorphic-webcrypto/src/react-native',
            'fast-text-encoding': 'fast-text-encoding/text',
            jsonld: '@digitalcredentials/jsonld',
            'jsonld-signatures': '@digitalcredentials/jsonld-signatures',
          },
        },
      ],
    ],
  };
};
