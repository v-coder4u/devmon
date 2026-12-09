const test = require('node:test');
const assert = require('node:assert/strict');
const { loadServer } = require('./helpers');

const { classify, frameworkOf, kindOf, newer } = loadServer('classify');

test('groups processes by what they are', () => {
  const cases = {
    '/opt/homebrew/bin/node /Users/x/app/node_modules/.bin/vite': 'Vite / bundlers',
    'node /x/node_modules/.bin/next dev': 'Next.js',
    'next-server (v15.1.0)': 'Next.js',
    'python3 manage.py runserver 8000': 'Python',
    'ruby bin/rails server': 'Ruby',
    '/usr/bin/java -Xmx512m org.gradle.launcher.daemon.bootstrap.GradleDaemon 8.5': 'Build daemons',
    '/usr/bin/java -jar target/app.jar': 'Java / Spring',
    '/Users/x/.local/bin/codex': 'Other AI agents',
    'node /opt/homebrew/lib/node_modules/@google/gemini-cli/dist/index.js': 'Other AI agents',
    '/Users/x/.local/bin/claude': 'Claude Code',
    'node /x/node_modules/@playwright/mcp/cli.js': 'MCP servers',
    '/Users/x/Library/Caches/ms-playwright/chromium-1148/chrome-mac/Chromium.app/Contents/MacOS/Chromium --remote-debugging-pipe': 'Playwright browsers',
    'node /x/node_modules/jest-worker/build/processChild.js': 'Test workers',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome': 'Chrome',
    '/Applications/Arc.app/Contents/MacOS/Arc': 'Arc',
    '/Applications/Brave Browser.app/Contents/Frameworks/Brave Browser Framework.framework/Helpers/Brave Browser Helper (Renderer).app/Contents/MacOS/Brave Browser Helper (Renderer) --type=renderer': 'Brave',
    '/Applications/Xcode.app/Contents/Developer/Applications/Simulator.app/Contents/MacOS/Simulator': 'Simulators / emulators',
    '/Applications/Xcode.app/Contents/MacOS/Xcode': 'Editors / IDE',
    '/opt/homebrew/opt/postgresql@16/bin/postgres -D /opt/homebrew/var/postgresql@16': 'Postgres',
    '/opt/homebrew/opt/mysql/bin/mysqld': 'Other databases',
    '/Users/x/go/bin/air': 'Go',
    'bun run --hot src/index.ts': 'Bun / Deno',
    '-zsh': 'Shells',
    '/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder': `${process.platform === 'linux' ? 'Linux' : 'macOS'} + other apps`,
  };
  for (const [cmd, group] of Object.entries(cases)) assert.equal(classify(cmd), group, cmd);
});

test('names detected dev servers by framework', () => {
  const cases = [
    ['node /app/node_modules/.bin/vite', 'Vite / bundlers', 'Vite'],
    ['node /app/node_modules/.bin/nuxt dev', 'Vite / bundlers', 'Nuxt'],
    ['python3 manage.py runserver', 'Python', 'Django'],
    ['/venv/bin/python -m uvicorn main:app --reload', 'Python', 'FastAPI'],
    ['ruby bin/rails server', 'Ruby', 'Rails'],
    ['java -cp target/classes org.springframework.boot.loader.JarLauncher', 'Java / Spring', 'Spring Boot'],
    ['java -jar app.jar', 'Java / Spring', 'Java'],
    ['node server.js', 'Node (other)', 'Node'],
  ];
  for (const [cmd, group, name] of cases) assert.equal(frameworkOf(cmd, group, '/nonexistent'), name, cmd);
});

test('picks how a server gets its memory limit', () => {
  assert.equal(kindOf('Java / Spring'), 'java');
  assert.equal(kindOf('Next.js'), 'node');
  assert.equal(kindOf('Vite / bundlers'), 'node');
  assert.equal(kindOf('Python'), 'other');
});

test('compares versions for the update notice', () => {
  assert.equal(newer('0.2.0', '0.1.9'), true);
  assert.equal(newer('1.0.0', '0.9.9'), true);
  assert.equal(newer('0.1.0', '0.1.0'), false);
  assert.equal(newer('0.1.0', '0.2.0'), false);
  assert.equal(newer('0.10.0', '0.9.0'), true);
});

test('groups .NET, Swift, Flutter and Scala tooling', () => {
  const cases = {
    '/usr/local/share/dotnet/dotnet watch run --project Api': '.NET',
    '/Users/x/.vscode/extensions/ms-dotnettools/.roslyn/Microsoft.CodeAnalysis.LanguageServer': '.NET',
    '/usr/bin/sourcekit-lsp': 'Swift',
    '/Users/x/flutter/bin/cache/dart-sdk/bin/dartaotruntime /Users/x/flutter/bin/cache/flutter_tools.snapshot run': 'Flutter / Dart',
    '/usr/bin/java -Xmx2g -jar /opt/sbt/bin/sbt-launch.jar ~run': 'Java / Spring',
  };
  for (const [cmd, group] of Object.entries(cases)) assert.equal(classify(cmd), group, cmd);
  assert.equal(frameworkOf('dotnet watch run', '.NET', '/nowhere'), 'ASP.NET');
});
