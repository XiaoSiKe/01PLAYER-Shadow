import Foundation
import ExpoModulesCore

// One UUID per native process, including if Expo replaces the JavaScript runtime in that process.
public final class RunProcessModule: Module {
  private static let processId = UUID().uuidString
  public func definition() -> ModuleDefinition {
    Name("RunProcess")
    Constant("id") { Self.processId }
  }
}
