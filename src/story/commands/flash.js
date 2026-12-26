// Flash (AdvFlashCommand.Execute): UIAdvWidget.Flash(CalcDuration(Duration, 0.3)): the front canvas' white FlashView
// fading out; awaited unless IsNoWait. No other row field is read.
// Pass c.Duration directly (not `c.Duration || 0`) so an omitted Duration uses def 0.3s while an explicit Duration: 0 stays instant.
export const Flash = (c, p) => p.noWait(c, p.ctx.ui.flash(p.calcDuration(c.Duration, 0.3)));
