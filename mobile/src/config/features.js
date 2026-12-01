const proFlag = process.env.EXPO_PUBLIC_ENABLE_PRO === "true";

export const FEATURES = {
  ENABLE_PRO_MODULE: proFlag,
  ENABLE_PRO_ROLES_SIGNUP: proFlag,
  ENABLE_FLASH_SALES: proFlag,
};

/**
 * Interrupteurs de fonctionnalités (Feature Flags) — SoliShare
 * Phase 1 (C2C Étudiants uniquement) : EXPO_PUBLIC_ENABLE_PRO=false (par défaut)
 * Phase 2 (Ouverture Commerçants / Ventes Flash) : EXPO_PUBLIC_ENABLE_PRO=true
 */