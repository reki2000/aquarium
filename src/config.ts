// World units are meters. Tank sits centered on x/z with its inner bottom at y = 0.

/** Standard Japanese 60cm tank (60 x 30 x 36 cm). */
export const TANK = {
  width: 0.6,
  depth: 0.3,
  height: 0.36,
  glass: 0.006,
  waterLevel: 0.33,
} as const;

export const WATER_BOX = {
  min: [-TANK.width / 2, 0, -TANK.depth / 2] as const,
  max: [TANK.width / 2, TANK.waterLevel, TANK.depth / 2] as const,
};

export type QualityTier = 'high' | 'medium' | 'low';

export interface QualitySettings {
  pixelRatio: number;
  shadowMapSize: number;
  /** Resolution of the shared caustic pattern. */
  causticSize: number;
  ao: boolean;
  dof: boolean;
  bloom: boolean;
  particles: number;
  /** Samples per ray and resolution of the light shafts. */
  shaftSteps: number;
  shaftScale: number;
  /** Spacing of the soil pellets (m). */
  granule: number;
  /** Share of the full number of leaves. */
  foliage: number;
  /** Share of the default number of shrimp. */
  shrimp: number;
}

export const QUALITY: Record<QualityTier, QualitySettings> = {
  high: { pixelRatio: Math.min(window.devicePixelRatio, 2), shadowMapSize: 2048, causticSize: 1024, ao: true, dof: true, bloom: true, particles: 2600, shaftSteps: 18, shaftScale: 0.5, granule: 0.0027, foliage: 1, shrimp: 1 },
  medium: { pixelRatio: 1, shadowMapSize: 1024, causticSize: 512, ao: true, dof: true, bloom: true, particles: 1400, shaftSteps: 12, shaftScale: 0.5, granule: 0.0031, foliage: 0.7, shrimp: 1 },
  low: { pixelRatio: 0.75, shadowMapSize: 512, causticSize: 512, ao: false, dof: false, bloom: false, particles: 500, shaftSteps: 8, shaftScale: 0.4, granule: 0.0048, foliage: 0.4, shrimp: 0.7 },
};
