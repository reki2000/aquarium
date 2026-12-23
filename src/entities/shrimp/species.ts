/** The three freshwater species kept in the tank. All profile values are fractions of body length. */
export const SPECIES_IDS = ['cherry', 'amano', 'bee'] as const;
export type SpeciesId = (typeof SPECIES_IDS)[number];

export interface SpeciesBehavior {
  /** Cruising speeds (m/s). */
  walk: number;
  swim: number;
  /** Relative odds of the next activity. */
  odds: { walk: number; graze: number; rest: number; groom: number; swim: number };
  /** Cheliped picks per second for one claw. */
  pickRate: number;
}

export interface SpeciesDef {
  id: SpeciesId;
  label: string;
  scientific: string;
  defaultCount: number;
  /** Rostrum tip → telson tip of an adult female (m). */
  length: number;
  /** Male size relative to a female. */
  maleScale: number;
  /** [s, dorsal height, ventral height, half width]; height 0 is the substrate. */
  profile: readonly (readonly [number, number, number, number])[];
  /** Rostrum tip s; the blade grows out of the dorsal midline above the eyes. */
  rostrumTip: number;
  rostrumRise: number;
  antenna: number;
  antennule: number;
  legRadius: number;
  /** How far the profile is lowered towards the ground in the standing pose. */
  crouch: number;
  /** Body depth relative to the profile; an artistic choice, not a measurement. */
  slim: number;
  /** Share of females carrying eggs under the abdomen. */
  berried: number;
  eggSize: number;
  behavior: SpeciesBehavior;
}

export const SPECIES: Record<SpeciesId, SpeciesDef> = {
  // Compact, evenly arched, saturated red. Constant unhurried grazing with short hops.
  cherry: {
    id: 'cherry', label: 'Red cherry', scientific: 'Neocaridina davidi', defaultCount: 20,
    length: 0.026, maleScale: 0.78,
    profile: [
      [0.095, 0.222, 0.196, 0.012], [0.12, 0.25, 0.183, 0.026], [0.16, 0.267, 0.158, 0.04], [0.23, 0.279, 0.126, 0.054],
      [0.31, 0.283, 0.109, 0.06], [0.39, 0.276, 0.11, 0.058], [0.48, 0.287, 0.112, 0.057], [0.57, 0.291, 0.118, 0.054],
      [0.66, 0.273, 0.128, 0.047], [0.74, 0.236, 0.129, 0.038], [0.83, 0.186, 0.114, 0.028], [0.9, 0.145, 0.097, 0.021], [1, 0.09, 0.07, 0.012],
    ],
    rostrumTip: 0, rostrumRise: 0.004, antenna: 0.95, antennule: 0.36, legRadius: 0.0064, crouch: 0.024, slim: 0.8, berried: 0.3, eggSize: 0.02,
    behavior: { walk: 0.0075, swim: 0.05, odds: { walk: 0.42, graze: 0.34, rest: 0.06, groom: 0.09, swim: 0.09 }, pickRate: 2.6 },
  },
  // Nearly twice as long, straighter and slimmer; glassy. Restless, fast walker and strong swimmer.
  amano: {
    id: 'amano', label: 'Amano (Yamato)', scientific: 'Caridina multidentata', defaultCount: 10,
    length: 0.044, maleScale: 0.76,
    profile: [
      [0.095, 0.202, 0.18, 0.011], [0.12, 0.226, 0.166, 0.024], [0.16, 0.242, 0.144, 0.036], [0.23, 0.256, 0.116, 0.049],
      [0.31, 0.262, 0.1, 0.054], [0.39, 0.257, 0.102, 0.052], [0.48, 0.262, 0.108, 0.05], [0.57, 0.26, 0.116, 0.047],
      [0.66, 0.244, 0.124, 0.041], [0.74, 0.215, 0.124, 0.034], [0.83, 0.176, 0.112, 0.025], [0.9, 0.143, 0.098, 0.019], [1, 0.1, 0.082, 0.011],
    ],
    rostrumTip: 0.012, rostrumRise: 0.012, antenna: 1.2, antennule: 0.42, legRadius: 0.0049, crouch: 0.016, slim: 0.8, berried: 0.35, eggSize: 0.0095,
    behavior: { walk: 0.014, swim: 0.085, odds: { walk: 0.48, graze: 0.24, rest: 0.04, groom: 0.08, swim: 0.16 }, pickRate: 3.4 },
  },
  // Short, deep-bodied and porcelain-opaque. Slow, methodical grazer that seldom swims.
  bee: {
    id: 'bee', label: 'Crystal red (bee)', scientific: 'Caridina cantonensis', defaultCount: 16,
    length: 0.024, maleScale: 0.82,
    profile: [
      [0.095, 0.224, 0.194, 0.014], [0.12, 0.255, 0.18, 0.029], [0.16, 0.275, 0.153, 0.044], [0.23, 0.29, 0.12, 0.06],
      [0.31, 0.296, 0.102, 0.067], [0.39, 0.29, 0.102, 0.065], [0.48, 0.302, 0.104, 0.064], [0.57, 0.305, 0.11, 0.06],
      [0.66, 0.285, 0.122, 0.052], [0.74, 0.244, 0.125, 0.041], [0.83, 0.19, 0.112, 0.03], [0.9, 0.146, 0.095, 0.022], [1, 0.09, 0.07, 0.012],
    ],
    rostrumTip: 0.035, rostrumRise: -0.004, antenna: 1.05, antennule: 0.38, legRadius: 0.006, crouch: 0.024, slim: 0.8, berried: 0.25, eggSize: 0.021,
    behavior: { walk: 0.0055, swim: 0.042, odds: { walk: 0.36, graze: 0.45, rest: 0.05, groom: 0.09, swim: 0.05 }, pickRate: 2.2 },
  },
};
