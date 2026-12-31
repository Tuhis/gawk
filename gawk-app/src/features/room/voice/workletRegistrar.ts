// Registers one AudioWorklet processor on a context, once: a second
// registration of the same name throws. A failed one is forgotten, so the
// next caller tries again.
export function workletRegistrar(source: string): (ctx: AudioContext) => Promise<void> {
  const registered = new WeakMap<BaseAudioContext, Promise<void>>();
  return (ctx) => {
    let p = registered.get(ctx);
    if (!p) {
      const url = URL.createObjectURL(new Blob([source], { type: 'application/javascript' }));
      p = ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
      p.catch(() => registered.delete(ctx));
      registered.set(ctx, p);
    }
    return p;
  };
}
