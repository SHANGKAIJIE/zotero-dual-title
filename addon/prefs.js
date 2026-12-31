// Dual Title 默认偏好设置
// 注意：translationFontSize 使用 px（默认 12），不再使用 em 倍率
pref("enableDualTitle", true);
pref("displayMode", "original-translated");
pref("titleOrder", "original-first");
pref("subtitleFontWeight", "normal");
pref("translationFontSize", 12);
// 亮色主题下的副标题颜色（默认 #6b6b6b）
pref("translationColor", "#6b6b6b");
// 暗色主题下的副标题颜色（跟随 Zotero 亮暗主题切换，默认 #b9b9b9）
pref("translationColorDark", "#b9b9b9");
pref("translationGap", 2);
pref("autoTranslate", true);
pref("feedTranslate", false);
// rowHeightMultiplier 以字符串类型注册，避免 Mozilla 偏好系统按 int 截断小数
pref("rowHeightMultiplier", "2");
// childRowHeightMode: "follow"=跟随主条目, "keep"=保持不变
pref("childRowHeightMode", "keep");
pref("chineseRowHeightMode", "follow");
