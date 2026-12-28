/** Jump history of one tab: places left by jumping, not by scrolling. */
export class History<T> {
  private readonly past: T[] = [];
  private readonly future: T[] = [];

  jump(from: T) {
    this.past.push(from);
    this.future.length = 0;
  }

  back(current: T): T | undefined {
    const to = this.past.pop();
    if (to !== undefined) this.future.push(current);
    return to;
  }

  forward(current: T): T | undefined {
    const to = this.future.pop();
    if (to !== undefined) this.past.push(current);
    return to;
  }
}
