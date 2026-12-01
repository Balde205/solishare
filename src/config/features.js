const proFlag = process.env.EXPO_PUBLIC_ENABLE_PRO === "true";

export const FEATURES = {
  ENABLE_PRO_MODULE: proFlag,
  ENABLE_PRO_ROLES_SIGNUP: proFlag,
  ENABLE_FLASH_SALES: proFlag,
};
