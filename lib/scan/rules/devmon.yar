// DevMon's bundled detection rules. MIT licence, written for DevMon. version: 2026.12.12
//
// Every rule has meta: description (shown to the user), severity (info|low|medium|high|critical), confidence
// (low|medium|high), applies_to (file kinds: shell python node ruby perl applescript macho elf text data any),
// author, and false_positives (when it is known to fire on something harmless).
// A rule names a *behaviour*, never a malware family: matching one says what the file does, not who wrote it.
// Rules run in DevMon's own engine (lib/scan/yara.js): no modules, no for-loops, no xor/base64 strings.
// Keep every repeat in a regex bounded ({0,400}, not *): a long hostile line must not make a rule slow.

rule EICAR_Test_File {
  meta:
    description = "The EICAR antivirus test file. It is harmless and exists only to check that scanners work."
    severity = "high"
    confidence = "high"
    applies_to = "any"
    author = "DevMon"
    false_positives = "none: it is meant to be found"
  strings:
    $start = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$"
    $name = "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*"
  condition:
    $start at 0 and $name and filesize < 128
}

rule Password_Prompt_Phishing {
  meta:
    description = "Shows a fake macOS password box (an AppleScript dialog with a hidden answer). Mac password stealers do this to get your login password."
    severity = "high"
    confidence = "medium"
    applies_to = "shell applescript macho"
    author = "DevMon"
    false_positives = "admin scripts that ask for a password this way; rare"
  strings:
    $osa = "osascript" nocase
    $dialog = "display dialog" nocase
    $hidden = "hidden answer" nocase
  condition:
    $dialog and $hidden and ($osa or filesize < 2MB)
}

rule Download_Piped_To_Shell {
  meta:
    description = "Downloads a script and runs it straight away without saving it, so nothing checks it first."
    severity = "medium"
    confidence = "low"
    applies_to = "shell applescript"
    author = "DevMon"
    false_positives = "official installers (Homebrew, rustup, nvm) are run this way; check where it downloads from"
  strings:
    $pipe = /(curl|wget)[^\n|;&]{0,400}\|\s*(sudo\s+)?(\/usr)?(\/bin\/)?(ba|z|da|k)?sh\b/
  condition:
    $pipe
}

rule Base64_Decoded_And_Run {
  meta:
    description = "Decodes hidden (base64) text and runs it. Hiding the real commands like this is typical of malware droppers."
    severity = "high"
    confidence = "medium"
    applies_to = "shell applescript macho"
    author = "DevMon"
    false_positives = "very rare in normal scripts"
  strings:
    $b1 = /base64\s+(-d|-D|--decode)[^\n;]{0,200}\|\s*(sudo\s+)?(\/bin\/)?(ba|z|da)?sh\b/
    $b2 = /(ba|z)?sh\s+-c\s+["']?\$\(\s*(echo|printf)\s+[^)]{0,4000}\|\s*base64\s+(-d|-D|--decode)/
    $b3 = /eval\s+["']?\$\([^)]{0,4000}base64\s+(-d|-D|--decode)/
  condition:
    any of them
}

rule Reverse_Shell {
  meta:
    description = "Opens a remote shell: it connects out and gives another computer control of this one."
    severity = "high"
    confidence = "high"
    applies_to = "shell python perl ruby applescript"
    author = "DevMon"
    false_positives = "security training material"
  strings:
    $tcp = /(ba)?sh\s+-i[>&0-9 ]{0,20}\/dev\/(tcp|udp)\//
    $nc = /\bnc(at)?\s[-\w ]{0,40}-\w*e\s+\/bin\/(ba|z)?sh/
    $pty = "pty.spawn("
    $sock = "socket.socket("
    $dup = "os.dup2("
  condition:
    $tcp or $nc or ($pty and $sock and $dup)
}

rule Security_Protection_Disabled {
  meta:
    description = "Turns off a macOS protection: Gatekeeper, System Integrity Protection, or the download quarantine check."
    severity = "high"
    confidence = "medium"
    applies_to = "shell applescript macho"
    author = "DevMon"
    false_positives = "setup scripts for lab machines"
  strings:
    $spctl = /spctl\s+--(master|global)-disable/
    $sip = "csrutil disable"
    $lsq = /defaults\s+write\s+com\.apple\.LaunchServices\s+(\x27|")?LSQuarantine(\x27|")?\s+-bool\s+(false|NO|0)/
  condition:
    any of them
}

rule Quarantine_Flag_Removed {
  meta:
    description = "Removes the 'downloaded from the internet' mark from files, so macOS doesn't check them when they open. Fake installers tell you to do this."
    severity = "medium"
    confidence = "low"
    applies_to = "shell applescript"
    author = "DevMon"
    false_positives = "developers' own scripts for tools they built"
  strings:
    $x = /xattr\s+(-r\s+)?-[a-z]*[cd]/
  condition:
    $x and (filesize < 20KB)
}

rule Keychain_Dump {
  meta:
    description = "Dumps the macOS keychain, where saved passwords and keys live."
    severity = "high"
    confidence = "high"
    applies_to = "shell applescript macho python"
    author = "DevMon"
    false_positives = "password migration tools"
  strings:
    $dump = /security\s+dump-keychain/
    $cb = "chainbreaker"
  condition:
    any of them
}

rule Keychain_Read_And_Send {
  meta:
    description = "Reads a saved password from the keychain and sends data over the internet in the same script."
    severity = "high"
    confidence = "medium"
    applies_to = "shell applescript"
    author = "DevMon"
    false_positives = "deploy scripts that read a token and call an API"
  strings:
    $read = /security\s+find-(generic|internet)-password\s[^\n]{0,400}-w/
    $send = /curl\s[^\n]{0,400}(-F|--form|-d|--data|-T|--upload-file|-X\s*POST)/
  condition:
    $read and $send
}

rule Credential_Store_Collector {
  meta:
    description = "Knows where browsers keep saved passwords and cookies AND where crypto wallets live. Information stealers carry lists like this."
    severity = "high"
    confidence = "medium"
    applies_to = "shell python node applescript macho elf"
    author = "DevMon"
    false_positives = "browser migration and backup tools may list browser paths, but rarely wallets too"
  strings:
    $b1 = "Login Data"
    $b2 = "/Cookies"
    $b3 = "Web Data"
    $b4 = "logins.json"
    $b5 = "cookies.sqlite"
    $b6 = "key4.db"
    $b7 = "login.keychain"
    $w1 = "exodus.wallet" nocase
    $w2 = "Electrum/wallets"
    $w3 = "nkbihfbeogaeaoehlefnkodbefgpgknn"
    $w4 = "Coinomi"
    $w5 = "atomic/Local Storage"
    $w6 = "Telegram Desktop/tdata"
  condition:
    3 of ($b*) and 1 of ($w*)
}

rule Exfiltration_To_Chat_Bot {
  meta:
    description = "Packs files into an archive and sends them to a Telegram bot or Discord webhook. Stealers use these to collect what they took."
    severity = "high"
    confidence = "medium"
    applies_to = "shell python node applescript macho"
    author = "DevMon"
    false_positives = "backup scripts that post to a chat; check what it sends"
  strings:
    $tg = /api\.telegram\.org\/bot[^\s"']{0,120}\/send(Document|Photo)/
    $dc = /discord(app)?\.com\/api\/webhooks\//
    $zip1 = /ditto\s+-c/
    $zip2 = /zip\s+-[a-z]*r/
    $zip3 = "zipfile.ZipFile("
  condition:
    ($tg or $dc) and any of ($zip*)
}

rule Coin_Miner {
  meta:
    description = "Contains a cryptocurrency mining configuration. Hidden miners use your CPU and power for someone else."
    severity = "medium"
    confidence = "medium"
    applies_to = "shell python node perl macho elf data"
    author = "DevMon"
    false_positives = "miners you installed on purpose"
  strings:
    $s1 = "stratum+tcp://"
    $s2 = "stratum+ssl://"
    $s3 = "stratum+tls://"
    $x1 = "xmrig" nocase
    $x2 = "--donate-level"
    $x3 = "randomx" nocase
  condition:
    any of ($s*) or 2 of ($x*)
}

rule Launch_Agent_Planted_By_Download {
  meta:
    description = "Downloads something and sets it to start every time you log in (writes a LaunchAgent and loads it)."
    severity = "medium"
    confidence = "medium"
    applies_to = "shell applescript"
    author = "DevMon"
    false_positives = "installers of tools that run in the background; check what it starts"
  strings:
    $dl = /\b(curl|wget)\s/
    $agent = "Library/LaunchAgents/"
    $load = /launchctl\s+(load|bootstrap)/
  condition:
    all of them
}

rule Admin_Shell_From_AppleScript {
  meta:
    description = "An AppleScript that downloads something and runs commands with administrator rights."
    severity = "medium"
    confidence = "medium"
    applies_to = "applescript shell macho"
    author = "DevMon"
    false_positives = "installer helpers"
  strings:
    $do = "do shell script" nocase
    $admin = "with administrator privileges" nocase
    $dl = /\b(curl|wget)\s/
  condition:
    all of them
}

rule Linux_Preload_Hijack {
  meta:
    description = "Writes to /etc/ld.so.preload, which makes every program on the system load a chosen library. Rootkits use this to hide."
    severity = "high"
    confidence = "high"
    applies_to = "shell python elf"
    author = "DevMon"
    false_positives = "very rare"
  strings:
    $p = /(>>?|tee\s+(-a\s+)?)\s*\/etc\/ld\.so\.preload/
  condition:
    $p
}
