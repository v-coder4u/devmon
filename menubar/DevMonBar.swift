// DevMon menu-bar icon: shows memory % in colour, polls DevMon's /api/stats every 5 s.
// Build: ./install.sh (compiles with swiftc, no Xcode project needed)
import Cocoa
import CryptoKit
import Security
import UserNotifications

// DevMon's settings folder comes as the first argument (install.sh passes it); the port is read from its config.json
let stateDir = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : NSHomeDirectory() + "/.devmon"
var base: String {
    if let env = ProcessInfo.processInfo.environment["DEVMON_PORT"], let p = Int(env) { return "http://localhost:\(p)" }
    if let data = FileManager.default.contents(atPath: stateDir + "/config.json"),
       let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
       let p = json["port"] as? Int { return "http://localhost:\(p)" }
    return "http://localhost:7777"
}

// DevMon only answers its owner (lib/auth.js): every request is signed with the token in the settings folder, and an
// answer counts only when it carries DevMon's proof, so a program that took the port while DevMon was down is ignored.
func devmonKey() -> String? {
    guard let s = try? String(contentsOfFile: stateDir + "/token", encoding: .utf8) else { return nil }
    let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
    return t.count == 64 ? t : nil
}
func hmacHex(_ key: String, _ msg: String) -> String {
    HMAC<SHA256>.authenticationCode(for: Data(msg.utf8), using: SymmetricKey(data: Data(key.utf8))).map { String(format: "%02x", $0) }.joined()
}
func signed(_ path: String, _ method: String = "GET") -> (URLRequest, String?) {
    var req = URLRequest(url: URL(string: base + path)!); req.httpMethod = method
    guard let key = devmonKey() else { return (req, nil) }
    var b = [UInt8](repeating: 0, count: 16)
    guard SecRandomCopyBytes(kSecRandomDefault, b.count, &b) == errSecSuccess else { return (req, nil) }
    let ts = Int(Date().timeIntervalSince1970), n = b.map { String(format: "%02x", $0) }.joined()
    req.setValue("v1.\(ts).\(n).\(hmacHex(key, "\(ts).\(n).\(method).\(path)"))", forHTTPHeaderField: "X-DevMon-Auth")
    return (req, n)
}
func proven(_ resp: URLResponse?, _ nonce: String?) -> Bool {
    guard let n = nonce, let key = devmonKey(), let h = resp as? HTTPURLResponse, let p = h.value(forHTTPHeaderField: "X-DevMon-Proof") else { return false }
    return p == hmacHex(key, "proof.\(n)")
}

final class App: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    let menu = NSMenu()
    var timer: Timer?
    // DevMon's notifications are shown by this app, so clicking one opens the dashboard
    // (osascript notifications belong to Script Editor and open it instead). The server sends them in /api/stats "notices".
    var notifyState = "unknown"   // granted / denied / unknown, reported to the server so it doesn't notify twice
    var lastNotice: Double? = nil // highest notice id already handled; nil until the first poll, so old ones aren't replayed

    func applicationDidFinishLaunching(_ n: Notification) {
        if Bundle.main.bundleIdentifier != nil { // UNUserNotificationCenter only works inside the .app bundle
            let center = UNUserNotificationCenter.current()
            center.delegate = self
            center.requestAuthorization(options: [.alert, .sound]) { ok, err in
                FileHandle.standardError.write("notifications: \(ok ? "allowed" : "not allowed")\(err.map { " (\($0.localizedDescription))" } ?? "")\n".data(using: .utf8)!)
                DispatchQueue.main.async { self.notifyState = ok ? "granted" : "denied" }
            }
        }
        item.menu = menu
        setTitle("DevMon …", .secondaryLabelColor)
        refresh()
        timer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in self?.refresh() }
    }

    func setTitle(_ s: String, _ c: NSColor) {
        item.button?.attributedTitle = NSAttributedString(string: s, attributes: [
            .foregroundColor: c, .font: NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .semibold)])
    }

    func fmt(_ b: Double) -> String { b >= 1073741824 ? String(format: "%.1f GB", b / 1073741824) : String(format: "%.0f MB", b / 1048576) }

    func refresh() {
        let (req, nonce) = signed("/api/stats?client=bar&notify=\(notifyState)")
        URLSession.shared.dataTask(with: req) { data, resp, _ in
            let json = proven(resp, nonce) ? data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } : nil
            DispatchQueue.main.async { self.render(json) }
        }.resume()
    }

    func render(_ d: [String: Any]?) {
        menu.removeAllItems()
        guard let d = d, let mem = d["mem"] as? [String: Any],
              let used = mem["used"] as? Double, let total = mem["total"] as? Double else {
            setTitle("DevMon ⚠︎", .systemRed)
            menu.addItem(withTitle: "DevMon server isn't running", action: nil, keyEquivalent: "")
            menu.addItem(.separator()); addQuit(); return
        }
        showNotices(d["notices"] as? [[String: Any]] ?? [])
        let free = (mem["freePct"] as? Double) ?? -1
        let pct = Int((100 * used / total).rounded())
        let forecast = d["forecast"] as? [String: Any]
        let minsLeft = forecast?["minutesLeft"] as? Double
        let th = d["thresholds"] as? [String: Double] ?? [:]
        let critical = (free >= 0 && free < (th["criticalFreePct"] ?? 12)) || (minsLeft ?? 999) < (th["criticalMinutes"] ?? 5)
        let warn = (free >= 0 && free < (th["warnFreePct"] ?? 25)) || (minsLeft ?? 999) < (th["warnMinutes"] ?? 20)
        let color: NSColor = critical ? .systemRed : warn ? .systemOrange : .systemGreen
        setTitle("● \(pct)%", color)

        info("Memory: \(fmt(used)) of \(fmt(total)) · \(Int(free))% free")
        if let m = minsLeft { info(String(format: "Runs out in about %.0f min at this rate", m)) }
        if let cpu = d["cpu"] as? [String: Any], let avg = cpu["avg"] as? Double { info("CPU: \(Int(avg))%") }
        menu.addItem(.separator())

        if let claude = d["claude"] as? [[String: Any]], !claude.isEmpty {
            info("Claude sessions")
            for c in claude.sorted(by: { ($0["rss"] as? Double ?? 0) > ($1["rss"] as? Double ?? 0) }).prefix(5) {
                let rss = c["rss"] as? Double ?? 0
                let cwd = ((c["cwd"] as? String) ?? "").replacingOccurrences(of: NSHomeDirectory(), with: "~")
                info("   \(fmt(rss))  \(cwd.split(separator: "/").suffix(2).joined(separator: "/"))", warn: rss > 1.5 * 1073741824)
            }
            menu.addItem(.separator())
        }
        if let services = d["services"] as? [[String: Any]] {
            let all = services + ((d["detected"] as? [[String: Any]]) ?? [])
            let running = all.filter { ($0["running"] as? Bool) == true }
            if !running.isEmpty {
                info("Dev servers")
                for s in running { info("   \(fmt(s["rss"] as? Double ?? 0))  \(s["name"] as? String ?? "")") }
                menu.addItem(.separator())
            }
        }
        if let leaks = d["leaks"] as? [[String: Any]], let l = leaks.first {
            info(String(format: "Growing: %@ +%.0f MB/min", l["name"] as? String ?? "", l["growth"] as? Double ?? 0), warn: true)
            menu.addItem(.separator())
        }
        if let events = d["events"] as? [[String: Any]], let e = events.first, let t = e["t"] as? Double,
           Date().timeIntervalSince1970 * 1000 - t < 24 * 3600 * 1000 {
            let mins = Int((Date().timeIntervalSince1970 * 1000 - t) / 60000)
            info("Last crash: \(e["title"] as? String ?? "") (\(mins < 60 ? "\(mins) min" : "\(mins / 60) h") ago)", warn: true)
            if let resume = e["resume"] as? String {
                let c = NSMenuItem(title: "   Copy resume command", action: #selector(copyText(_:)), keyEquivalent: "")
                c.target = self; c.representedObject = resume; menu.addItem(c)
            }
            menu.addItem(.separator())
        }
        if let profiles = d["profiles"] as? [[String: Any]] {
            let sub = NSMenu()
            for p in profiles {
                let i = NSMenuItem(title: p["name"] as? String ?? "", action: #selector(applyProfile(_:)), keyEquivalent: "")
                i.target = self; i.representedObject = p["id"] as? String; sub.addItem(i)
            }
            let pi = NSMenuItem(title: "Work profile", action: nil, keyEquivalent: ""); pi.submenu = sub; menu.addItem(pi)
        }
        let open = NSMenuItem(title: "Open DevMon", action: #selector(openPage), keyEquivalent: "o"); open.target = self; menu.addItem(open)
        let freeIt = NSMenuItem(title: "Free memory now", action: #selector(freeMemory), keyEquivalent: "f"); freeIt.target = self; menu.addItem(freeIt)
        menu.addItem(.separator()); addQuit()
    }

    func showNotices(_ list: [[String: Any]]) {
        let ids = list.compactMap { $0["id"] as? Double }
        guard let last = lastNotice else { lastNotice = ids.max() ?? 0; return }
        for n in list {
            guard let id = n["id"] as? Double, id > last, let msg = n["msg"] as? String, notifyState == "granted" else { continue }
            let c = UNMutableNotificationContent()
            c.title = "DevMon"; c.body = msg; c.sound = .default
            UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "devmon-\(Int(id))", content: c, trigger: nil))
        }
        lastNotice = max(last, ids.max() ?? last)
    }
    // clicking a notification opens the dashboard
    func userNotificationCenter(_ c: UNUserNotificationCenter, didReceive r: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        openPage(); done()
    }
    func userNotificationCenter(_ c: UNUserNotificationCenter, willPresent n: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        done([.banner, .sound])
    }

    func info(_ s: String, warn: Bool = false) {
        let i = NSMenuItem(title: s, action: nil, keyEquivalent: "")
        if warn { i.attributedTitle = NSAttributedString(string: s, attributes: [.foregroundColor: NSColor.systemOrange]) }
        menu.addItem(i)
    }
    func addQuit() { let q = NSMenuItem(title: "Quit menu-bar icon", action: #selector(quit), keyEquivalent: "q"); q.target = self; menu.addItem(q) }

    @objc func copyText(_ sender: NSMenuItem) {
        guard let t = sender.representedObject as? String else { return }
        NSPasteboard.general.clearContents(); NSPasteboard.general.setString(t, forType: .string)
    }
    @objc func applyProfile(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String else { return }
        post("/api/profile", body: ["id": id])
    }
    func post(_ path: String, body: [String: Any]) {
        var (req, nonce) = signed(path, "POST")
        req.setValue("1", forHTTPHeaderField: "X-DevMon"); req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        URLSession.shared.dataTask(with: req) { data, resp, _ in
            let msg = !proven(resp, nonce) ? "DevMon didn't answer (or something else is on its port)." : data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }?["msg"] as? String ?? "Done"
            DispatchQueue.main.async { let a = NSAlert(); a.messageText = "DevMon"; a.informativeText = msg; a.runModal(); self.refresh() }
        }.resume()
    }
    // a one-time code signs the browser in; the key itself never goes into a URL
    @objc func openPage() {
        var (req, nonce) = signed("/api/login-code", "POST")
        req.setValue("1", forHTTPHeaderField: "X-DevMon"); req.setValue("application/json", forHTTPHeaderField: "Content-Type"); req.httpBody = "{}".data(using: .utf8)
        URLSession.shared.dataTask(with: req) { data, resp, _ in
            let code = proven(resp, nonce) ? data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }?["code"] as? String : nil
            let link = code.map { base + "/#login=" + $0 } ?? base
            DispatchQueue.main.async { NSWorkspace.shared.open(URL(string: link)!) }
        }.resume()
    }
    @objc func quit() { NSApp.terminate(nil) }
    @objc func freeMemory() {
        var (req, nonce) = signed("/api/free-memory", "POST")
        req.setValue("1", forHTTPHeaderField: "X-DevMon")
        URLSession.shared.dataTask(with: req) { data, resp, _ in
            let msg = !proven(resp, nonce) ? "DevMon didn't answer (or something else is on its port)." : data.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }?["msg"] as? String ?? "Done"
            DispatchQueue.main.async {
                let a = NSAlert(); a.messageText = "DevMon"; a.informativeText = msg; a.runModal()
                self.refresh()
            }
        }.resume()
    }
}

let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
