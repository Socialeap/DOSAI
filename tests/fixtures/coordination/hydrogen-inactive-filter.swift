import Darwin
import Foundation

#if FILTER_REHEARSAL
import NetworkExtension

@objc(DOSAIInactiveFilterDataProvider)
final class DOSAIInactiveFilterDataProvider: NEFilterDataProvider {
    override func startFilter(completionHandler: @escaping (Error?) -> Void) {
        completionHandler(NSError(domain: "com.socialeap.dosai.hydrogen-peer-fixture.filter", code: 1))
    }

    override func handleNewFlow(_ flow: NEFilterFlow) -> NEFilterNewFlowVerdict {
        .drop()
    }
}

let identity = "filter"
#else
let identity = "host"
#endif

// The rehearsal offers local status only. No system-extension bootstrap,
// filter settings, enrollment, socket access, or activation request.
guard Array(CommandLine.arguments.dropFirst()) == ["--describe"] else {
    print("HOLD. INACTIVE_REHEARSAL")
    exit(2)
}
print("DOSAI_HYDROGEN_INACTIVE_" + identity.uppercased())
