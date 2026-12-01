import rollingDiceSprite from '../../assets/CuteDice - AssetPack_v1.0/dice_roll_numbers.png';
import whiteDiceSprite from '../../assets/CuteDice - AssetPack_v1.0/PixelDice_White.png';

export { rollingDiceSprite, whiteDiceSprite };

let preloaded = false;

export function preloadDiceSprites(): void {
  if (preloaded || typeof Image === 'undefined') {
    return;
  }
  preloaded = true;
  for (const src of [rollingDiceSprite, whiteDiceSprite]) {
    const img = new Image();
    img.src = src;
    if (typeof img.decode === 'function') {
      void img.decode().catch(() => {});
    }
  }
}

export function resetDicePreloadForTests(): void {
  preloaded = false;
}
