"use strict";

// Adds the notification service extension of a build that uses its own push service, and gives
// it and the app that service's address.

const fs = require("node:fs");
const path = require("node:path");
const {
  withDangerousMod,
  withEntitlementsPlist,
  withInfoPlist,
  withXcodeProject,
} = require("expo/config-plugins");

const TARGET_NAME = "T3NotificationService";
const SOURCE = `${TARGET_NAME}.swift`;

const escapeXml = (value) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const dict = (entries) =>
  `<dict>${Object.entries(entries)
    .map(
      ([key, value]) =>
        `<key>${key}</key>${typeof value === "string" ? `<string>${escapeXml(value)}</string>` : dict(value)}`,
    )
    .join("\n")}</dict>`;

const infoPlist = (entries) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">${dict(entries)}</plist>\n`;

/** @param {{ url: string; token: string; bundleIdentifier: string; deploymentTarget: string }} options */
module.exports = function withNotificationService(config, options) {
  const serviceKeys = { T3PushServiceURL: options.url, T3PushServiceToken: options.token };

  config = withInfoPlist(config, (cfg) => {
    Object.assign(cfg.modResults, serviceKeys);
    // The extension shows each thread as a message from its project.
    cfg.modResults.NSUserActivityTypes = [
      ...new Set([...(cfg.modResults.NSUserActivityTypes ?? []), "INSendMessageIntent"]),
    ];
    return cfg;
  });
  config = withEntitlementsPlist(config, (cfg) => {
    cfg.modResults["com.apple.developer.usernotifications.communication"] = true;
    return cfg;
  });
  config = withDangerousMod(config, [
    "ios",
    (cfg) => {
      const directory = path.join(cfg.modRequest.platformProjectRoot, TARGET_NAME);
      fs.mkdirSync(directory, { recursive: true });
      fs.copyFileSync(
        path.join(__dirname, "notification-service", SOURCE),
        path.join(directory, SOURCE),
      );
      fs.writeFileSync(
        path.join(directory, "Info.plist"),
        infoPlist({
          CFBundleDevelopmentRegion: "$(DEVELOPMENT_LANGUAGE)",
          CFBundleDisplayName: cfg.name,
          CFBundleExecutable: "$(EXECUTABLE_NAME)",
          CFBundleIdentifier: "$(PRODUCT_BUNDLE_IDENTIFIER)",
          CFBundleInfoDictionaryVersion: "6.0",
          CFBundleName: "$(PRODUCT_NAME)",
          CFBundlePackageType: "$(PRODUCT_BUNDLE_PACKAGE_TYPE)",
          CFBundleShortVersionString: "$(MARKETING_VERSION)",
          CFBundleVersion: "$(CURRENT_PROJECT_VERSION)",
          NSExtension: {
            NSExtensionPointIdentifier: "com.apple.usernotifications.service",
            NSExtensionPrincipalClass: `$(PRODUCT_MODULE_NAME).${TARGET_NAME}`,
          },
          ...serviceKeys,
        }),
      );
      return cfg;
    },
  ]);
  return withXcodeProject(config, (cfg) => {
    const project = cfg.modResults;
    if (project.pbxTargetByName(TARGET_NAME)) return cfg;
    const objects = project.hash.project.objects;
    // addTarget links the extension to the app only when these sections exist.
    objects.PBXTargetDependency ??= {};
    objects.PBXContainerItemProxy ??= {};

    // Xcode 27.2 rejects a file reference shared between groups, so Info.plist stays out of it.
    const group = project.addPbxGroup([SOURCE], TARGET_NAME, TARGET_NAME);
    const mainGroup = project.getFirstProject().firstProject.mainGroup;
    project.addToPbxGroup(group.uuid, mainGroup);

    const target = project.addTarget(
      TARGET_NAME,
      "app_extension",
      TARGET_NAME,
      options.bundleIdentifier,
    );
    project.addBuildPhase([SOURCE], "PBXSourcesBuildPhase", "Sources", target.uuid);
    project.addBuildPhase([], "PBXFrameworksBuildPhase", "Frameworks", target.uuid);

    const configurations = project.pbxXCBuildConfigurationSection();
    for (const configuration of Object.values(configurations)) {
      const settings = configuration?.buildSettings;
      if (settings?.PRODUCT_NAME !== `"${TARGET_NAME}"`) continue;
      Object.assign(settings, {
        CODE_SIGN_STYLE: "Automatic",
        CURRENT_PROJECT_VERSION: `"${cfg.ios?.buildNumber ?? "1"}"`,
        INFOPLIST_FILE: `"${TARGET_NAME}/Info.plist"`,
        IPHONEOS_DEPLOYMENT_TARGET: options.deploymentTarget,
        MARKETING_VERSION: `"${cfg.version ?? "1.0"}"`,
        SWIFT_VERSION: "5.0",
        TARGETED_DEVICE_FAMILY: '"1,2"',
      });
    }
    return cfg;
  });
};
