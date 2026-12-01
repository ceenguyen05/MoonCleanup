// Intents the Equipment Tuning panel raises. One port: the sim's `purchase` intent covers buying a node or fitting,
// fitting an owned one (free) and taking a fitted one off (free), so the UI only ever sends item ids.

import { createContext, useContext } from "react";

export interface EquipmentIntentPort {
  /** `upgrade_tree.<owner>.<node>` or `fitting.<owner>.<fitting>`; `priceLm` is the price shown (0 for a swap). */
  readonly purchase: (itemId: string, priceLm: number) => void;
}

export const NO_EQUIPMENT_INTENTS: EquipmentIntentPort = { purchase: () => undefined };

export const UiEquipmentIntentsContext = createContext<EquipmentIntentPort>(NO_EQUIPMENT_INTENTS);

export function useEquipmentIntents(): EquipmentIntentPort {
  return useContext(UiEquipmentIntentsContext);
}
