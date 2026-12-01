const fs = require('node:fs');
const path = require('node:path');
const {
  BLOCK_END,
  BLOCK_START,
  configureIosExcludeSqliteBackup,
} = require('../withIosExcludeSqliteBackup');

const SAMPLE_SWIFT_APP_DELEGATE = `import Expo
import UIKit

@UIApplicationMain
public class AppDelegate: ExpoAppDelegate {
  public override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }
}
`;

const SAMPLE_OBJC_APP_DELEGATE = `#import "AppDelegate.h"

@implementation AppDelegate

- (BOOL)application:(UIApplication *)application didFinishLaunchingWithOptions:(NSDictionary *)launchOptions
{
  return [super application:application didFinishLaunchingWithOptions:launchOptions];
}

@end
`;

describe('withIosExcludeSqliteBackup + app.json backup hardening (SEC-11)', () => {
  it('injects Documents/SQLite isExcludedFromBackup idempotently into Swift AppDelegate', () => {
    const once = configureIosExcludeSqliteBackup(SAMPLE_SWIFT_APP_DELEGATE, 'swift');
    expect(once).toContain(BLOCK_START);
    expect(once).toContain(BLOCK_END);
    expect(once).toContain('values.isExcludedFromBackup = true');
    expect(once).toContain('appendingPathComponent("SQLite", isDirectory: true)');
    expect(once.indexOf(BLOCK_END)).toBeLessThan(once.indexOf('return super.application('));

    const twice = configureIosExcludeSqliteBackup(once, 'swift');
    expect(twice).toBe(once);
  });

  it('supports Objective-C AppDelegate', () => {
    const out = configureIosExcludeSqliteBackup(SAMPLE_OBJC_APP_DELEGATE, 'objc');
    expect(out).toContain('NSURLIsExcludedFromBackupKey');
    expect(out.indexOf(BLOCK_END)).toBeLessThan(out.indexOf('return [super application:'));
  });

  it('configures android.allowBackup = false and registers withIosExcludeSqliteBackup in app.json', () => {
    const appJsonPath = path.resolve(__dirname, '..', '..', 'app.json');
    const appJson = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'));

    expect(appJson.expo.android.allowBackup).toBe(false);
    expect(appJson.expo.plugins).toContain('./plugins/withIosExcludeSqliteBackup');
  });
});
