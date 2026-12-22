export const EXTENSION_NAME = "mirastyle-compaction";
export const SUMMARY_VERSION = 1;
export const AUTOCONTINUE_FLAG = "mirastyle-compaction-autocontinue";
// Pi sets every boolean extension flag it sees to true (agent-session-services.js
// applyExtensionFlagValues), so `--flag=false` cannot reach the extension. Disabling
// a default-on behavior therefore needs its own flag.
export const NO_AUTOCONTINUE_FLAG = "mirastyle-compaction-no-autocontinue";
export const HINT_THRESHOLD_FLAG = "mirastyle-compaction-hint-threshold";
export const HINT_REPEAT_THRESHOLD_FLAG = "mirastyle-compaction-hint-repeat-threshold";
export const NO_HINT_FLAG = "mirastyle-compaction-no-hint";
export const HINT_MESSAGE_TYPE = "mirastyle-compaction-hint";
