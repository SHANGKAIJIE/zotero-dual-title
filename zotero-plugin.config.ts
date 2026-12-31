import { defineConfig } from "zotero-plugin-scaffold";
import pkg from "./package.json";

export default defineConfig({
  source: ["src", "addon"],
  dist: ".scaffold/build",
  name: pkg.config.addonName,
  id: pkg.config.addonID,
  namespace: pkg.config.addonRef,
  updateURL: `https://github.com/{{owner}}/{{repo}}/releases/download/release/${
    pkg.version.includes("-") ? "update-beta.json" : "update.json"
  }`,
  xpiDownloadLink:
    "https://github.com/{{owner}}/{{repo}}/releases/download/v{{version}}/{{xpiName}}.xpi",

  build: {
    assets: ["addon/**/*.*"],
    // update.json 生成配置：保留全部历史版本列表、不生成 update_hash（参考 addon/update.json 简洁格式）
    makeUpdateJson: {
      updates: [
        {
          version: "0.1.8",
          update_link:
            "https://github.com/SHANGKAIJIE/zotero-dual-title/releases/download/v0.1.8/dual-title.xpi",
        },
        {
          version: "0.1.7",
          update_link:
            "https://github.com/SHANGKAIJIE/zotero-dual-title/releases/download/v0.1.7/dual-title.xpi",
        },
        {
          version: "0.1.6",
          update_link:
            "https://github.com/SHANGKAIJIE/zotero-dual-title/releases/download/v0.1.6/dual-title.xpi",
        },
        {
          version: "0.1.5",
          update_link:
            "https://github.com/SHANGKAIJIE/zotero-dual-title/releases/download/v0.1.5/dual-title.xpi",
        },
        {
          version: "0.1.4",
          update_link:
            "https://github.com/SHANGKAIJIE/zotero-dual-title/releases/download/v0.1.4/dual-title.xpi",
        },
        {
          version: "0.1.3",
          update_link:
            "https://github.com/SHANGKAIJIE/zotero-dual-title/releases/download/v0.1.3/dual-title.xpi",
        },
        {
          version: "0.1.2",
          update_link:
            "https://github.com/SHANGKAIJIE/zotero-dual-title/releases/download/v0.1.2/dual-title.xpi",
        },
        {
          version: "0.1.1",
          update_link:
            "https://github.com/SHANGKAIJIE/zotero-dual-title/releases/download/v0.1.1/dual-title.xpi",
        },
        {
          version: "0.1.0",
          update_link:
            "https://github.com/SHANGKAIJIE/zotero-dual-title/releases/download/v0.1.0/dual-title.xpi",
        },
      ],
      hash: false,
      // 参考 addon/update.json 简洁格式：不生成 applications 字段
      applications: false,
    },
    define: {
      ...pkg.config,
      author: pkg.author,
      description: pkg.description,
      homepage: pkg.homepage,
      buildVersion: pkg.version,
      buildTime: "{{buildTime}}",
    },
    prefs: {
      prefix: pkg.config.prefsPrefix,
    },
    esbuildOptions: [
      {
        entryPoints: ["src/index.ts"],
        define: {
          __env__: `"${process.env.NODE_ENV}"`,
        },
        bundle: true,
        target: "firefox115",
        outfile: `.scaffold/build/addon/content/scripts/${pkg.config.addonRef}.js`,
      },
    ],
  },
});
