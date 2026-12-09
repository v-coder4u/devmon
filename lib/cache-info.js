// Plain-language notes for each cache DevMon offers to clear, keyed by the cache's name.
//   what   what it is, in one sentence
//   after  what happens if you clear it
//   cost   safe = rebuilt automatically, you hardly notice · rebuild = the next build/start is slower · download = needs the internet to fetch again
const INFO = {
  // ---- per project ----
  'Next.js build cache': { what: 'Compiled pages and images that Next.js keeps between builds so "next build" is faster.', after: 'The next build takes longer while it is filled again.', cost: 'rebuild' },
  'Next.js dev-server cache': { what: 'What "next dev" has compiled so far, so pages open fast after a restart.', after: 'The dev server compiles pages again the first time you open them. Only cleared while that server is stopped.', cost: 'rebuild' },
  'Vite dependency cache': { what: 'Your packages pre-bundled by Vite so the dev server starts quickly.', after: 'Vite rebuilds it on the next start (usually a few seconds).', cost: 'safe' },
  'Tool cache (Babel, webpack, ESLint…)': { what: 'Results saved by build and lint tools inside node_modules/.cache to skip repeated work.', after: 'The next build or lint run is slower once.', cost: 'rebuild' },
  'Turborepo cache': { what: 'Saved outputs of earlier Turborepo tasks (builds, tests) so unchanged ones are skipped.', after: 'Turborepo runs every task in full the next time.', cost: 'rebuild' },
  'Parcel cache': { what: "Parcel's saved build work.", after: 'The next build is slower once. Only cleared while that server is stopped.', cost: 'rebuild' },
  'Angular cache': { what: "Angular CLI's saved build work.", after: 'The next ng build or ng serve is slower once.', cost: 'rebuild' },
  'Nuxt build output': { what: 'Files Nuxt generates when it builds or runs the app.', after: 'Nuxt generates them again on the next start or build.', cost: 'rebuild' },
  'SvelteKit build output': { what: 'Files SvelteKit generates (types, routes, build output).', after: 'SvelteKit generates them again on the next start or build.', cost: 'rebuild' },
  'Rust build output': { what: 'Everything cargo has compiled for this project (the target folder). Often several GB.', after: 'The next cargo build compiles everything again, which can take minutes.', cost: 'rebuild' },
  'Elixir build output': { what: 'Compiled code in the _build folder.', after: 'mix compiles the project again next time.', cost: 'rebuild' },
  'Swift build output': { what: 'Compiled code and fetched packages in the .build folder.', after: 'swift build compiles again and may fetch packages.', cost: 'rebuild' },
  'Dart tool cache': { what: "Dart and Flutter's working files for this project (.dart_tool).", after: 'Recreated by the next flutter pub get / flutter run.', cost: 'rebuild' },
  'Flutter build output': { what: 'Built apps and intermediate files from flutter build/run.', after: 'The next flutter run or build compiles again.', cost: 'rebuild' },
  'Laravel cache': { what: "Laravel's cached data and views (storage/framework/cache).", after: 'Laravel fills it again as pages are used.', cost: 'safe' },
  'Rails cache': { what: "Rails' cached assets and fragments (tmp/cache).", after: 'Rails fills it again as pages are used.', cost: 'safe' },
  'mypy cache': { what: "mypy's saved type-check results.", after: 'The next type check is slower once.', cost: 'safe' },
  'Ruff cache': { what: "Ruff's saved lint results.", after: 'The next lint run is slower once.', cost: 'safe' },
  'Gradle project cache': { what: "Gradle's working files for this project (.gradle folder), e.g. an Android app.", after: 'The next Gradle build is slower once. Only cleared while that server is stopped.', cost: 'rebuild' },

  // ---- shared by all projects ----
  'npm download cache': { what: 'Every package npm has downloaded, kept so installs work offline and go faster.', after: 'Your projects keep working. The next npm install downloads packages again.', cost: 'download' },
  'Yarn cache': { what: 'Every package Yarn has downloaded.', after: 'Your projects keep working. The next yarn install downloads packages again.', cost: 'download' },
  'pnpm store': { what: "pnpm's single copy of every package. Your projects' node_modules link to these files instead of copying them.", after: 'Frees less than shown, because files still used by a project stay on disk. Run "pnpm store prune" instead to remove only unused packages; the next pnpm install downloads the rest again.', cost: 'download' },
  'Bun cache': { what: 'Packages Bun has downloaded.', after: 'The next bun install downloads packages again.', cost: 'download' },
  'Deno cache': { what: 'Remote modules and npm packages Deno has downloaded.', after: 'Deno downloads them again the next time they are used.', cost: 'download' },
  'pip cache': { what: 'Python packages pip has downloaded or built.', after: 'Installed packages keep working. The next pip install downloads them again.', cost: 'download' },
  'uv cache': { what: 'Python packages uv has downloaded or built.', after: 'Existing virtual environments keep working. The next uv sync/install downloads again.', cost: 'download' },
  'Hugging Face models': { what: 'AI models and datasets downloaded from Hugging Face. Can be many GB.', after: 'Each model downloads again (possibly GBs) the next time a script uses it.', cost: 'download' },
  'Go build cache': { what: 'Compiled Go packages, reused between builds and tests.', after: 'The next go build or go test compiles more and is slower once.', cost: 'rebuild' },
  'Gradle caches': { what: 'Libraries and build results Gradle has downloaded for all your Java, Kotlin and Android projects.', after: 'The next Gradle build downloads libraries again and is slow once.', cost: 'download' },
  'Gradle versions': { what: 'Each Gradle version your projects have used (from ./gradlew), a few hundred MB each.', after: 'The next ./gradlew downloads the version that project needs.', cost: 'download' },
  'Maven repository': { what: 'Every Java library Maven has downloaded for your projects (~/.m2).', after: 'The next mvn build downloads all its libraries again, which can take a while. Avoid if you are offline or use a private company repository.', cost: 'download' },
  'Cargo registry': { what: 'Source code of every Rust crate cargo has downloaded.', after: 'The next cargo build downloads the crates it needs again.', cost: 'download' },
  'NuGet packages': { what: 'Every .NET package that has been restored on this machine.', after: 'The next dotnet restore/build downloads the packages again.', cost: 'download' },
  'Composer cache': { what: 'PHP packages Composer has downloaded.', after: 'Projects keep working. The next composer install downloads again.', cost: 'download' },
  'CocoaPods cache': { what: 'iOS libraries CocoaPods has downloaded.', after: 'The next pod install downloads them again.', cost: 'download' },
  'Dart/Flutter packages': { what: 'Every Dart and Flutter package downloaded by pub (~/.pub-cache).', after: 'Run flutter pub get in a project to download what it needs again.', cost: 'download' },
  'Xcode DerivedData': { what: 'Build products and indexes Xcode keeps for every project you have opened. Often many GB.', after: 'Xcode rebuilds and re-indexes the next time you open or build a project.', cost: 'rebuild' },
  'iOS Simulator caches': { what: 'Cached data of the iOS Simulator.', after: 'The Simulator recreates it; the first launch is slower.', cost: 'safe' },
  'Homebrew downloads': { what: 'Installers Homebrew downloaded for apps and tools that are already installed.', after: 'Nothing you have installed is affected. Same as "brew cleanup".', cost: 'safe' },
  'JetBrains IDE caches': { what: 'Indexes and caches of IntelliJ, WebStorm, PyCharm and other JetBrains IDEs.', after: 'The IDE re-indexes your projects on the next start (slow for a few minutes).', cost: 'rebuild' },
  'Playwright MCP profiles': { what: 'Browser profiles left behind by the Playwright MCP server that AI agents use to browse.', after: 'Logins made inside that automated browser are lost; a fresh profile is created next time.', cost: 'safe' },
  'Playwright browsers': { what: 'The browsers Playwright downloaded for tests and automation.', after: 'Playwright downloads them again (a few hundred MB) on the next test run.', cost: 'download' },
  'Chrome cache': { what: 'Images, scripts and files of websites you have visited, saved by Chrome.', after: 'Does not log you out or delete history, passwords or bookmarks. Websites load a little slower the first time.', cost: 'safe' },
  'Chromium cache': { what: 'Website files saved by Chromium.', after: 'Does not log you out or delete history. Websites load a little slower the first time.', cost: 'safe' },
  'Brave cache': { what: 'Website files saved by Brave.', after: 'Does not log you out or delete history. Websites load a little slower the first time.', cost: 'safe' },
  'Edge cache': { what: 'Website files saved by Microsoft Edge.', after: 'Does not log you out or delete history. Websites load a little slower the first time.', cost: 'safe' },
  'Arc cache': { what: 'Website files saved by Arc.', after: 'Does not log you out or delete history. Websites load a little slower the first time.', cost: 'safe' },
  'Firefox cache': { what: 'Website files saved by Firefox.', after: 'Does not log you out or delete history. Websites load a little slower the first time.', cost: 'safe' },
};

const COST_LABEL = { safe: 'Safe', rebuild: 'Slower next build', download: 'Re-downloads' };
const CUSTOM = { what: 'A folder you added in Settings.', after: 'The folder is deleted; whatever uses it has to recreate it.', cost: 'custom' };

const cacheInfo = (kind, custom) => (custom ? CUSTOM : INFO[kind] || CUSTOM);

module.exports = { INFO, COST_LABEL, cacheInfo };
