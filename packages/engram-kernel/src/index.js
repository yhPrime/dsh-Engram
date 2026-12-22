// Public K0 surface of the self-owned Engram kernel.
export { Kernel, PluginHandle, createKernel } from './kernel.js';
export { AuditLog } from './audit.js';
export { CapabilityRegistry, CapabilitySlot } from './capability.js';
export { ContractRegistry, KernelError, parseVersion, isVersionCompatible } from './contract.js';
export {
  FeatureSwitchManifest,
  FEATURE_SWITCH_REQUIRED_FIELDS,
  FEATURE_SWITCH_SCHEMA,
  validateSwitchEntry,
} from './switch-manifest.js';
