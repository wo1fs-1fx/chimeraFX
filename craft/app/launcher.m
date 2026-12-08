// ChimeraFX Studio.app's program (docs/CRAFT.md "ChimeraFX Studio.app").
//
// Double-clicked, it asks what to open: PhotoCraft's active layer or an image file. Opened with
// image files (the Finder's Open With, files dropped on it, LightCraft's Edit in Other Editor,
// VectorCraft's Edit Original), it opens each one. Either way it runs
// Contents/Resources/chimerafx/start (written by scripts/build-craft.mjs), which finds Node.js and
// starts the bridge in the background, then quits; start exits 127 when there is no Node.js. It
// checks first that start and the bridge are in the app: /bin/sh exits 127 for a missing script too.
//
// scripts/build-craft.mjs compiles it with the Command Line Tools, for Apple silicon and Intel and
// macOS 11 or newer (APP_MIN_MACOS), like ArtCraft's own apps. Until 0.2.9 the app was an
// AppleScript applet, whose program comes from the Mac that built it: on Apple silicon, 0.2.7's and
// 0.2.9's were built for macOS 26.5. The build fails if this file uses anything newer than macOS 11
// unguarded, except in messages to a receiver of type id or __kindof, which the compiler doesn't
// always check: so the app is App() here, never NSApp or sharedApplication (both __kindof).

#import <Cocoa/Cocoa.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>

static NSString *const kName = @"ChimeraFX Studio";

/** The application, typed, so that the compiler checks what is sent to it against macOS 11. */
static NSApplication *App(void) {
  return NSApplication.sharedApplication;
}

@interface CFXLauncher : NSObject <NSApplicationDelegate>
/** The app was opened with files: it opens those and asks nothing. */
@property (nonatomic) BOOL openedFiles;
/** Nothing can start (no Node.js, missing files, a failed start), and the app said why: it starts nothing more. */
@property (nonatomic) BOOL stopped;
@end

@implementation CFXLauncher

- (void)applicationWillFinishLaunching:(NSNotification *)note {
  App().mainMenu = [self mainMenu];
}

// When the app is opened with files, AppKit sends them before applicationDidFinishLaunching:.
- (void)application:(NSApplication *)app openURLs:(NSArray<NSURL *> *)urls {
  self.openedFiles = YES;
  for (NSURL *url in urls) {
    if (self.stopped) break;
    if (url.isFileURL) [self start:@[ @"edit", url.path ]];
  }
}

- (void)applicationDidFinishLaunching:(NSNotification *)note {
  if (!self.openedFiles) [self ask];
  [App() terminate:nil];
}

- (BOOL)applicationShouldHandleReopen:(NSApplication *)app hasVisibleWindows:(BOOL)visible {
  return NO;
}

- (BOOL)applicationSupportsSecureRestorableState:(NSApplication *)app {
  return YES;
}

/** Double-click: PhotoCraft's active layer, an image file, or nothing. */
- (void)ask {
  [App() activateIgnoringOtherApps:YES];
  NSAlert *alert = [NSAlert new];
  alert.messageText = kName;
  alert.informativeText = @"Open ChimeraFX Studio on the active layer of the document open in PhotoCraft, or on an image "
                          @"file (Apply writes the look into the file).\n\nTo edit photos from LightCraft, type ChimeraFX "
                          @"Studio as the Other editor in LightCraft › Settings… › General and choose sRGB below it, then use "
                          @"Photo › Edit In › Edit in Other Editor.";
  [alert addButtonWithTitle:@"PhotoCraft Layer"];  // the default button (Return)
  [alert addButtonWithTitle:@"Image File…"];
  [alert addButtonWithTitle:@"Cancel"];             // Esc
  NSModalResponse choice = [alert runModal];
  if (choice == NSAlertFirstButtonReturn) {
    [self start:@[ @"photocraft" ]];
  } else if (choice == NSAlertSecondButtonReturn) {
    NSOpenPanel *panel = [NSOpenPanel openPanel];
    panel.message = @"Open an image in ChimeraFX Studio:";
    panel.canChooseFiles = YES;
    panel.canChooseDirectories = NO;
    panel.allowsMultipleSelection = NO;
    panel.allowedContentTypes = @[ UTTypePNG, UTTypeTIFF, UTTypeJPEG ];
    if ([panel runModal] == NSModalResponseOK && panel.URL) [self start:@[ @"edit", panel.URL.path ]];
  }
}

/** Runs Contents/Resources/chimerafx/start with `args`; NO when it couldn't (and the app said why). */
- (BOOL)start:(NSArray<NSString *> *)args {
  NSString *own = [NSBundle.mainBundle.resourcePath stringByAppendingPathComponent:@"chimerafx"];
  NSString *script = [own stringByAppendingPathComponent:@"start"];
  // Checked first: /bin/sh exits 127 for a missing script too, which below means no Node.js.
  for (NSString *file in @[ script, [own stringByAppendingPathComponent:@"craft/chimerafx-craft.mjs"] ]) {
    if (![NSFileManager.defaultManager isReadableFileAtPath:file]) {
      [self cannotStart:@"ChimeraFX Studio can’t start: files it needs are missing from the app "
                        @"(Contents/Resources/chimerafx). Download ChimeraFX Studio again and replace this copy."];
      return NO;
    }
  }
  NSTask *task = [NSTask new];
  task.executableURL = [NSURL fileURLWithPath:@"/bin/sh"];
  task.arguments = [@[ script ] arrayByAddingObjectsFromArray:args];
  NSError *error = nil;
  if (![task launchAndReturnError:&error]) {
    [self cannotStart:[NSString stringWithFormat:@"ChimeraFX Studio couldn’t start: %@", error.localizedDescription]];
    return NO;
  }
  [task waitUntilExit];  // start puts the bridge in the background and returns at once
  int status = task.terminationStatus;
  if (status == 0) return YES;
  if (status == 127) {
    [self cannotStart:@"ChimeraFX Studio needs Node.js 20 or newer, and found none that runs on this Mac. Install it "
                      @"from nodejs.org or with Homebrew (on macOS 11 to 13.4: Node.js 22 from nodejs.org), then open "
                      @"ChimeraFX Studio again."];
    return NO;
  }
  [self cannotStart:[NSString stringWithFormat:@"ChimeraFX Studio couldn’t start (exit status %d). Its log is "
                                               @"~/Library/Logs/ChimeraFX/Craft.log.", status]];
  return NO;
}

/** Says why nothing can start, once: the app then starts nothing more, for the other files it was given too. */
- (void)cannotStart:(NSString *)text {
  self.stopped = YES;
  [self tell:text];
}

/** A message with the caution icon and OK. */
- (void)tell:(NSString *)text {
  [App() activateIgnoringOtherApps:YES];
  NSAlert *alert = [NSAlert new];
  alert.messageText = kName;
  alert.informativeText = text;
  alert.icon = [NSImage imageNamed:NSImageNameCaution];
  [alert addButtonWithTitle:@"OK"];
  [alert runModal];
}

/** The app menu and an Edit menu: the open panel's text fields take Cmd-C, Cmd-V and the rest from it. */
- (NSMenu *)mainMenu {
  NSMenu *bar = [NSMenu new];
  NSMenu *appMenu = [[NSMenu alloc] initWithTitle:kName];
  [appMenu addItemWithTitle:[@"Hide " stringByAppendingString:kName] action:@selector(hide:) keyEquivalent:@"h"];
  [appMenu addItem:[NSMenuItem separatorItem]];
  [appMenu addItemWithTitle:[@"Quit " stringByAppendingString:kName] action:@selector(terminate:) keyEquivalent:@"q"];
  [bar addItemWithTitle:kName action:nil keyEquivalent:@""].submenu = appMenu;
  NSMenu *edit = [[NSMenu alloc] initWithTitle:@"Edit"];
  [edit addItemWithTitle:@"Undo" action:@selector(undo:) keyEquivalent:@"z"];
  [edit addItemWithTitle:@"Redo" action:@selector(redo:) keyEquivalent:@"Z"];
  [edit addItem:[NSMenuItem separatorItem]];
  [edit addItemWithTitle:@"Cut" action:@selector(cut:) keyEquivalent:@"x"];
  [edit addItemWithTitle:@"Copy" action:@selector(copy:) keyEquivalent:@"c"];
  [edit addItemWithTitle:@"Paste" action:@selector(paste:) keyEquivalent:@"v"];
  [edit addItemWithTitle:@"Select All" action:@selector(selectAll:) keyEquivalent:@"a"];
  [bar addItemWithTitle:@"Edit" action:nil keyEquivalent:@""].submenu = edit;
  return bar;
}

@end

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    CFXLauncher *launcher = [CFXLauncher new];
    NSApplication *app = App();
    app.delegate = launcher;
    [app run];
  }
  return 0;
}
