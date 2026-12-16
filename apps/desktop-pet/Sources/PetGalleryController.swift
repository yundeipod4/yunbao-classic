import AppKit
import WebKit

/// Local preview only. Do not mount petPos, the workstation bridge, or any
/// script message handlers in this view. Closing the window releases the page.
@MainActor
final class PetGalleryController: NSWindowController, NSWindowDelegate, WKNavigationDelegate {
    private let onClose: () -> Void
    private let galleryURL: URL

    init?(onClose: @escaping () -> Void) {
        guard let file = Bundle.main.url(forResource: "gallery", withExtension: "html", subdirectory: "pet"),
              var source = URLComponents(url: file, resolvingAgainstBaseURL: false) else {
            NSLog("[Yunbao] Missing bundled motion gallery")
            return nil
        }
        source.fragment = LocaleManager.shared.language.rawValue
        guard let url = source.url else { return nil }
        self.onClose = onClose
        galleryURL = file
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        let page = WKWebView(frame: .zero, configuration: config)
        let panel = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1060, height: 730),
                             styleMask: [.titled, .closable, .miniaturizable, .resizable],
                             backing: .buffered, defer: true)
        panel.isReleasedWhenClosed = false
        panel.minSize = NSSize(width: 350, height: 400)
        panel.title = L("app.workstationMenu.gallery")
        panel.contentView = page
        panel.center()
        super.init(window: panel)
        panel.delegate = self
        page.navigationDelegate = self
        page.loadFileURL(url, allowingReadAccessTo: file.deletingLastPathComponent())
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("Use init(onClose:)") }

    func windowWillClose(_ notification: Notification) {
        onClose()
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = navigationAction.request.url
        decisionHandler(url?.isFileURL == true && url?.path == galleryURL.path ? .allow : .cancel)
    }
}
