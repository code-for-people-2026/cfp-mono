import * as migration_20261014_080000_image_generation from "./20261014_080000_image_generation";
import * as migration_20261013_163000_safety_operations from "./20261013_163000_safety_operations";
import * as profile from "./20261014_080000_wechat_profile";
import * as correction from "./20261014_103000_wechat_age_correction";
import * as age from "./20261013_181500_wechat_age_verification";
import * as privacyHistory from "./20261013_175000_privacy_history_inspection";
import * as privacyRevision from "./20261013_174000_privacy_revision";
import * as privacy from './20261013_151000_privacy_lifecycle';
import * as migration_20260930_123608_initial_preview from './20260930_123608_initial_preview';
import * as migration_20261002_014226_private_image_objects from './20261002_014226_private_image_objects';
import * as migration_20261010_060548_response_artifacts from './20261010_060548_response_artifacts';
import * as migration_20261012_035545_agent_configuration from './20261012_035545_agent_configuration';
import * as migration_20261013_125923_platform_model_quota from './20261013_125923_platform_model_quota';
import * as interaction from "./20261024_100000_interaction_safety";
import * as feishuAlerts from "./20261024_120000_feishu_alerts";
import * as a2aExecution from "./20261113_120000_a2a_execution";
import * as finiteSafetyRetention from "./20261114_090000_finite_safety_retention";
import * as expertHandoff from "./20261115_090000_expert_handoff";
import * as expertSubtitle from "./20261116_090000_expert_subtitle";
import * as expertHandoffPreamble from "./20261117_100000_handoff_preamble";
import * as firstAdminLatch from "./20261117_150000_first_admin_latch";
import * as ageReviewConversationEvidence from "./20261117_170000_age_review_conversation_evidence";
import * as renameAJoker from "./20261118_100000_rename_a_j_oker";
import * as webAuthAndBilling from "./20261210_150000_web_auth_and_billing";

export const migrations = [
  {
    up: migration_20260930_123608_initial_preview.up,
    down: migration_20260930_123608_initial_preview.down,
    name: '20260930_123608_initial_preview',
  },
  {
    up: migration_20261002_014226_private_image_objects.up,
    down: migration_20261002_014226_private_image_objects.down,
    name: '20261002_014226_private_image_objects',
  },
  {
    up: migration_20261010_060548_response_artifacts.up,
    down: migration_20261010_060548_response_artifacts.down,
    name: '20261010_060548_response_artifacts',
  },
  {
    up: migration_20261012_035545_agent_configuration.up,
    down: migration_20261012_035545_agent_configuration.down,
    name: '20261012_035545_agent_configuration',
  },
  {
    up: migration_20261013_125923_platform_model_quota.up,
    down: migration_20261013_125923_platform_model_quota.down,
    name: '20261013_125923_platform_model_quota'
  },
  { up: privacy.up, down: privacy.down, name: "20261013_151000_privacy_lifecycle" },
  { up: privacyRevision.up, down: privacyRevision.down, name: "20261013_174000_privacy_revision" },
  { up: privacyHistory.up, down: privacyHistory.down, name: "20261013_175000_privacy_history_inspection" },
  { up: age.up, down: age.down, name: "20261013_181500_wechat_age_verification" },
  { up: profile.up, down: profile.down, name: "20261014_080000_wechat_profile" },
  { up: correction.up, down: correction.down, name: "20261014_103000_wechat_age_correction" },
  { up: migration_20261013_163000_safety_operations.up, down: migration_20261013_163000_safety_operations.down, name: "20261013_163000_safety_operations" },
  { up: migration_20261014_080000_image_generation.up, down: migration_20261014_080000_image_generation.down, name: "20261014_080000_image_generation" },
  { up: interaction.up, down: interaction.down, name: "20261024_100000_interaction_safety" },
  { up: feishuAlerts.up, down: feishuAlerts.down, name: "20261024_120000_feishu_alerts" },
  { up: a2aExecution.up, down: a2aExecution.down, name: "20261113_120000_a2a_execution" },
  { up: finiteSafetyRetention.up, down: finiteSafetyRetention.down, name: "20261114_090000_finite_safety_retention" },
  { up: expertHandoff.up, down: expertHandoff.down, name: "20261115_090000_expert_handoff" },
  { up: expertSubtitle.up, down: expertSubtitle.down, name: "20261116_090000_expert_subtitle" },
  { up: expertHandoffPreamble.up, down: expertHandoffPreamble.down, name: "20261117_100000_handoff_preamble" },
  { up: firstAdminLatch.up, down: firstAdminLatch.down, name: "20261117_150000_first_admin_latch" },
  { up: ageReviewConversationEvidence.up, down: ageReviewConversationEvidence.down, name: "20261117_170000_age_review_conversation_evidence" },
  { up: renameAJoker.up, down: renameAJoker.down, name: "20261118_100000_rename_a_j_oker" },
  { up: webAuthAndBilling.up, down: webAuthAndBilling.down, name: "20261210_150000_web_auth_and_billing" },
];
