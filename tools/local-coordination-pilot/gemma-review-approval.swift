import AppKit
import Darwin

let arguments = Array(CommandLine.arguments.dropFirst())
guard arguments.count == 2,
      arguments[0] == "--validate-only" || arguments[0] == "--approve",
      arguments[1].utf8.count == 64,
      arguments[1].utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
else { exit(2) }

if arguments[0] == "--validate-only" {
    print("DOSAI_GEMMA_DIALOG_VALIDATED")
    exit(0)
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let alert = NSAlert()
alert.messageText = "Approve one local Gemma review?"
alert.informativeText = """
The M1 will run Gemma 4 once against the synthetic first-or-zero coverage sample. The model process cannot use the network or write files. The maximum external cost is $0. The request is capped at 64 generated tokens and 60 seconds. It returns a synthetic coverage result.

Approval SHA-256
\(arguments[1])

Choose Deny to cancel. To stop after approval, press Control-C in Terminal.
"""
alert.addButton(withTitle: "Deny").keyEquivalent = "\r"
alert.addButton(withTitle: "Approve one review").keyEquivalent = ""
if #available(macOS 14.0, *) {
    app.activate()
} else {
    app.activate(ignoringOtherApps: true)
}
guard alert.runModal() == .alertSecondButtonReturn else { exit(3) }
print(arguments[1])
