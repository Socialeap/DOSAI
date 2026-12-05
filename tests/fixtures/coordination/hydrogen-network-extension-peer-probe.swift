// Standalone SDK fixture. No provider registration or settings application.
import Darwin
import Foundation
import Network
import NetworkExtension

private final class Lease {
    let peer: Network.NWEndpoint
    let token: Data
    let startsAt: UInt64
    let expiresAt: UInt64
    private let lock = NSLock()
    private var consumed = false

    init(peer: Network.NWEndpoint, token: Data, startsAt: UInt64, expiresAt: UInt64) {
        self.peer = peer
        self.token = token
        self.startsAt = startsAt
        self.expiresAt = expiresAt
    }

    func admitOnce(
        peer observed: Network.NWEndpoint?, app: Data?, process: Data?,
        family: Int32, kind: Int32, protocolNumber: Int32,
        direction: NETrafficDirection, now: UInt64, stopped: Bool
    ) -> Bool {
        guard !stopped, startsAt <= now, now < expiresAt, direction == .outbound,
              family == AF_INET, kind == SOCK_STREAM, protocolNumber == IPPROTO_TCP,
              token.count == MemoryLayout<audit_token_t>.size,
              app == token, process == token,
              case let .hostPort(.ipv4(address), port) = observed,
              port.rawValue != 0 else { return false }
        guard Network.NWEndpoint.hostPort(host: .ipv4(address), port: port) == peer else { return false }
        lock.lock()
        defer { lock.unlock() }
        guard !consumed else { return false }
        consumed = true
        return true
    }

    // A projection of supported SDK fields for a protected flow. This probe
    // type-checks the projection without launching an NEFilterDataProvider.
    func verdict(for flow: NEFilterFlow, now: UInt64, stopped: Bool) -> NEFilterNewFlowVerdict {
        guard let socket = flow as? NEFilterSocketFlow else { return .drop() }
        return admitOnce(peer: socket.remoteFlowEndpoint, app: socket.sourceAppAuditToken,
                       process: socket.sourceProcessAuditToken, family: socket.socketFamily,
                       kind: socket.socketType, protocolNumber: socket.socketProtocol,
                       direction: socket.direction, now: now, stopped: stopped) ? .allow() : .drop()
    }
}

private enum ProbeError: Error {
    case failed(String)
}

private func require(_ condition: Bool, _ stage: String) throws {
    guard condition else { throw ProbeError.failed(stage) }
}

private func nativePeer(_ descriptor: Int32) throws -> (Network.NWEndpoint, Int32, Int32) {
    var storage = sockaddr_storage()
    var size = socklen_t(MemoryLayout<sockaddr_storage>.size)
    let status = withUnsafeMutablePointer(to: &storage) {
        $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { getpeername(descriptor, $0, &size) }
    }
    try require(status == 0, "peer readback")
    let family = Int32(storage.ss_family)
    var kind: Int32 = 0
    var kindSize = socklen_t(MemoryLayout<Int32>.size)
    try require(getsockopt(descriptor, SOL_SOCKET, SO_TYPE, &kind, &kindSize) == 0, "socket type readback")
    let endpoint: Network.NWEndpoint? = withUnsafePointer(to: &storage) { pointer in
        if family == AF_INET, size == MemoryLayout<sockaddr_in>.size {
            return pointer.withMemoryRebound(to: sockaddr_in.self, capacity: 1) {
                var address = $0.pointee.sin_addr
                guard let host = IPv4Address(Data(bytes: &address, count: 4)),
                      let port = Network.NWEndpoint.Port(rawValue: UInt16(bigEndian: $0.pointee.sin_port)) else { return nil }
                return .hostPort(host: .ipv4(host), port: port)
            }
        }
        if family == AF_INET6, size == MemoryLayout<sockaddr_in6>.size {
            return pointer.withMemoryRebound(to: sockaddr_in6.self, capacity: 1) {
                var address = $0.pointee.sin6_addr
                guard let host = IPv6Address(Data(bytes: &address, count: 16)),
                      let port = Network.NWEndpoint.Port(rawValue: UInt16(bigEndian: $0.pointee.sin6_port)) else { return nil }
                return .hostPort(host: .ipv6(host), port: port)
            }
        }
        return nil
    }
    guard let endpoint else { throw ProbeError.failed("unsupported peer") }
    return (endpoint, family, kind)
}

private func checkRules(for exact: Network.NWEndpoint) throws {
    // Rules identify flows for the callback. None of them grants egress.
    let match = NENetworkRule(remoteNetworkEndpoint: exact, remotePrefix: 32, localNetworkEndpoint: nil,
                              localPrefix: 0, protocol: .TCP, direction: .outbound)
    let loopback4 = NENetworkRule(destinationNetworkEndpoint: .hostPort(host: "127.0.0.0", port: .any),
                                  prefix: 8, protocol: .any)
    let loopback6 = NENetworkRule(destinationNetworkEndpoint: .hostPort(host: "::1", port: .any),
                                  prefix: 128, protocol: .any)
    let settings = NEFilterSettings(rules: [match, loopback4, loopback6].map {
        NEFilterRule(networkRule: $0, action: .filterData)
    }, defaultAction: .filterData)
    let exactReadback = settings.rules[0].networkRule
    try require(exactReadback.matchRemoteHostOrNetworkEndpoint == exact &&
                exactReadback.matchRemotePrefix == 32 && exactReadback.matchProtocol == .TCP &&
                exactReadback.matchDirection == .outbound, "exact IPv4 TCP rule")
    try require(settings.rules.count == 3 && settings.rules.allSatisfy { $0.action == .filterData } &&
                settings.defaultAction == .filterData &&
                settings.rules[1].networkRule.matchRemotePrefix == 8 &&
                settings.rules[2].networkRule.matchRemotePrefix == 128, "callback coverage shape")
    print("NETWORK_EXTENSION_RULE_READBACK_PASSED")
}

private func probe() throws {
    let descriptors = CommandLine.arguments.dropFirst().compactMap(Int32.init)
    try require(CommandLine.arguments.count == 5 && descriptors.count == 4, "probe descriptors")
    let (exact, family, kind) = try nativePeer(descriptors[0])
    let (offPort, _, _) = try nativePeer(descriptors[1])
    let (ipv6, family6, kind6) = try nativePeer(descriptors[2])
    let (udp, udpFamily, udpKind) = try nativePeer(descriptors[3])
    try require(exact != offPort && exact == udp && udpKind == SOCK_DGRAM && family6 == AF_INET6, "canary topology")
    try checkRules(for: exact)

    let token = Data(repeating: 1, count: MemoryLayout<audit_token_t>.size)
    let impostor = Data(repeating: 2, count: token.count)
    let lease = Lease(peer: exact, token: token, startsAt: 10, expiresAt: 20)
    func allowed(_ endpoint: Network.NWEndpoint?, family: Int32 = AF_INET, kind: Int32 = SOCK_STREAM,
                 number: Int32 = IPPROTO_TCP, direction: NETrafficDirection = .outbound,
                 app: Data? = nil, process: Data? = nil, time: UInt64 = 12, stopped: Bool = false) -> Bool {
        lease.admitOnce(peer: endpoint, app: app, process: process, family: family, kind: kind,
                      protocolNumber: number, direction: direction, now: time, stopped: stopped)
    }
    try require(!allowed(offPort, app: token, process: token), "different port")
    try require(!allowed(ipv6, family: family6, kind: kind6, app: token, process: token), "IPv6")
    try require(!allowed(udp, family: udpFamily, kind: udpKind, number: IPPROTO_UDP, app: token, process: token), "UDP")
    guard case let .hostPort(.ipv4(address), port) = exact, address == IPv4Address("127.0.0.1") else {
        throw ProbeError.failed("fixture loopback peer")
    }
    try require(!allowed(.hostPort(host: "127.0.0.2", port: port), app: token, process: token), "different IPv4")
    try require(!allowed(.hostPort(host: "hydrogen.fixture.invalid", port: port), app: token, process: token), "hostname")
    try require(!allowed(nil, app: token, process: token), "missing endpoint")
    try require(!allowed(exact, direction: .inbound, app: token, process: token), "inbound")
    try require(!allowed(exact, app: token, process: impostor), "foreign process")
    try require(!allowed(exact, app: impostor, process: token), "foreign app")
    try require(!allowed(exact, app: token), "missing process token")
    try require(!allowed(exact, app: token, process: token, time: 9), "future lease")
    try require(!allowed(exact, app: token, process: token, time: 20), "expired lease")
    try require(!allowed(exact, app: token, process: token, stopped: true), "stopped lease")
    try require(allowed(exact, family: family, kind: kind, app: token, process: token), "approved peer")
    try require(!allowed(exact, family: family, kind: kind, app: token, process: token), "replayed peer")
    print("SYNTHETIC_EXACT_PEER_VERDICTS_PASSED 15")
}

do {
    try probe()
} catch {
    print("HOLD. \(error)")
    exit(1)
}
