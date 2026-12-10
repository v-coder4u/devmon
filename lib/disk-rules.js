// What the disk map knows about folders in a home folder. One rule per line:
//   at      path relative to home; '*' matches any part of one folder name
//   os      'darwin' or 'linux' when the rule only makes sense on one
//   kind    colour on the map (see DM_KIND in index.html)
//   action  for the folder itself: 'delete' (rebuilt or re-downloaded when needed), 'trash' (undoable) or null (no button)
//   inner   for everything inside it (default: same as action)
//   what    one plain sentence shown when this exact folder is selected
// The most specific matching rule wins. Your own rules (Settings → Disk map rules) come before these,
// and PROTECTED folders come before everything: they never get a button.
const PROTECTED = ['.ssh', '.gnupg', '.password-store', '.kube', '.aws', '.azure', '.netrc', '.git-credentials', 'Library/Keychains',
  '.local/share/keyrings', '.pki', '.config/gcloud', '.config/gh'];
// Folders a user rule may never hand over (as a cache or as "my files"): whole top-level folders, app data roots,
// backups, and names so common they'd match all over the place.
const TOP = ['Desktop', 'Documents', 'Downloads', 'Library', 'Pictures', 'Music', 'Movies', 'Videos', 'Public', 'Applications', '.ssh', '.config', '.gnupg', '.local', 'snap'];
const NAME_DENY = [...TOP, 'Application Support', 'Containers', 'Group Containers', 'Mobile Documents', 'Backup', 'Caches', 'Users', 'home',
  'node_modules', 'src', 'app', 'lib'];

const many = (ats, rule) => ats.map((at) => ({ at, ...rule }));
const RULES = [
  // caches: the folders themselves stay (apps expect them), their contents can go
  { at: 'Library/Caches', os: 'darwin', kind: 'cache', action: null, inner: 'delete', what: 'Where apps keep caches. Each folder inside can be deleted; apps rebuild what they need.' },
  { at: '.cache', kind: 'cache', action: null, inner: 'delete', what: 'Where tools keep caches. Each folder inside can be deleted; tools rebuild what they need.' },
  { at: '.npm', kind: 'cache', action: null, inner: 'delete', what: "npm's download cache and the packages npx fetched. Safe to delete; they're downloaded again when needed." },
  { at: 'Library/Containers/*/Data/Library/Caches', os: 'darwin', kind: 'cache', action: 'delete', what: "An app's own cache. Safe to delete; the app rebuilds it." },
  ...many(['miniconda3/pkgs', 'anaconda3/pkgs', 'miniforge3/pkgs', 'opt/miniconda3/pkgs', '.conda/pkgs'], { kind: 'cache', action: 'delete', what: "conda's package downloads. Safe to delete (or run conda clean --all); environments keep working." }),
  { at: 'go/pkg/mod', kind: 'cache', action: null, what: "Go's module cache. Its files are read-only, so clear it with: go clean -modcache" },
  { at: 'Library/Unity/cache', os: 'darwin', kind: 'cache', action: 'delete', what: "Unity's package cache. Safe to delete; Unity downloads packages again." },
  { at: '.android/cache', kind: 'cache', action: 'delete' },
  // Linux app sandboxes
  { at: '.var/app/*/cache', os: 'linux', kind: 'cache', action: 'delete', what: "A Flatpak app's cache. Safe to delete; the app rebuilds it." },
  { at: 'snap/*/*/.cache', os: 'linux', kind: 'cache', action: 'delete', what: "A Snap app's cache. Safe to delete; the app rebuilds it." },
  { at: 'snap', os: 'linux', kind: 'apps', action: null, inner: null, what: 'Apps installed with Snap and their data. Remove apps with: snap remove <name>' },
  { at: '.local/share/flatpak', os: 'linux', kind: 'apps', action: null, inner: null, what: 'Apps installed with Flatpak. Remove apps with: flatpak uninstall <name>; flatpak uninstall --unused frees more.' },

  // developer tools
  { at: 'Library/Developer', os: 'darwin', kind: 'devtools', action: null, inner: null, what: 'Xcode build data, iOS simulators and device support files.' },
  { at: 'Library/Developer/Xcode/DerivedData', os: 'darwin', kind: 'devtools', action: 'delete', what: 'Build data Xcode makes for your projects. Deleting is safe: the next build makes it again, just more slowly.' },
  { at: 'Library/Developer/Xcode/* DeviceSupport', os: 'darwin', kind: 'devtools', action: 'delete', what: 'Debug files Xcode copied from each device you connected. Safe to delete; Xcode copies them again the next time you debug on a device.' },
  { at: 'Library/Developer/Xcode/Archives', os: 'darwin', kind: 'devtools', action: null, inner: null, what: 'App builds you archived for the App Store or testers. Keep the ones you may need to debug a released version.' },
  { at: 'Library/Developer/Xcode/Archives/*', os: 'darwin', kind: 'devtools', action: 'trash', inner: null, what: 'Archived app builds from one day. Keep them if you may need to debug that release.' },
  { at: 'Library/Developer/CoreSimulator/Devices', os: 'darwin', kind: 'devtools', action: null, inner: null, what: 'iOS simulators. "Remove old simulators" deletes the ones for iOS versions you no longer have installed; the rest stay.' },
  { at: 'Library/Developer/CoreSimulator/Caches', os: 'darwin', kind: 'devtools', action: 'delete', what: 'Simulator caches. Safe to delete; simulators rebuild them.' },
  { at: '.android/avd', kind: 'devtools', action: null, inner: null, what: 'Android emulators. Remove the ones you no longer use (or use Device Manager in Android Studio).' },
  { at: '.android/avd/*', kind: 'devtools', action: 'trash', inner: null, what: 'One Android emulator and its data.' },
  ...many(['Library/Android/sdk', 'Android/Sdk'], { kind: 'devtools', action: null, inner: null, what: 'The Android SDK. Remove versions you no longer build for in Android Studio → SDK Manager.' }),
  ...many(['Library/Android/sdk/system-images/*', 'Android/Sdk/system-images/*'], { kind: 'devtools', action: 'trash', inner: null, what: 'Emulator images for one Android version. Android Studio downloads them again if an emulator needs them.' }),
  ...many(['Library/Containers/com.docker.docker', '.docker', '.colima', '.orbstack', '.local/share/containers'], { kind: 'docker', action: null, inner: null, what: 'Docker or container images, containers and volumes. Free space with "docker system prune" or in Docker Desktop.' }),

  // games: uninstall in the launcher, so it knows they're gone
  ...many(['Library/Application Support/Steam/steamapps', '.local/share/Steam/steamapps', '.steam/steam/steamapps'], { kind: 'games', action: null, inner: null, what: 'Games installed with Steam. Uninstall them in Steam so it knows they are gone.' }),
  ...many(['Library/Application Support/Steam/steamapps/common/*', '.local/share/Steam/steamapps/common/*', '.steam/steam/steamapps/common/*'], { kind: 'games', action: null, inner: null, what: 'A game installed with Steam. Uninstall it in Steam (right-click → Manage → Uninstall) so Steam knows it is gone.' }),

  // backups and virtual machines: big, and each one is either needed or not
  { at: 'Library/Application Support/MobileSync/Backup', os: 'darwin', kind: 'backups', action: null, inner: null, what: 'iPhone and iPad backups. Remove old ones here or in Finder → your device → Manage Backups.' },
  { at: 'Library/Application Support/MobileSync/Backup/*', os: 'darwin', kind: 'backups', action: 'trash', inner: null, what: 'One iPhone or iPad backup. Check its date in Finder → your device → Manage Backups before removing it.' },
  ...many(['Parallels', 'VirtualBox VMs', '.vagrant.d/boxes', 'Library/Containers/com.utmapp.UTM/Data/Documents', '.local/share/gnome-boxes/images'], { kind: 'backups', action: null, inner: null, what: 'Virtual machines. Each one inside can be moved to the Trash once you no longer need it.' }),
  ...many(['Parallels/*', 'VirtualBox VMs/*', '.vagrant.d/boxes/*', 'Library/Containers/com.utmapp.UTM/Data/Documents/*', '.local/share/gnome-boxes/images/*'], { kind: 'backups', action: 'trash', inner: null, what: 'A virtual machine and its disk. Shut it down before moving it to the Trash.' }),
];

module.exports = { RULES, PROTECTED, TOP, NAME_DENY };
