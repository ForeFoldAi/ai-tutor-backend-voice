/** An allowance that refills with time: `size` at once, then `perSec`. */
export class Allowance {
  private left: number;
  private at = Date.now();

  constructor(
    private readonly size: number,
    private readonly perSec: number,
  ) {
    this.left = size;
  }

  take(n: number, now = Date.now()): boolean {
    this.left = Math.min(this.size, this.left + ((now - this.at) / 1000) * this.perSec);
    this.at = now;
    if (n > this.left) return false;
    this.left -= n;
    return true;
  }
}
