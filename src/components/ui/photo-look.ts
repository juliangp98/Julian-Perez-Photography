// How a photo behaves under the pointer, as a class string. In a file of its
// own for the reason given in tab-look.ts.

// A photo that grows slightly while its card, tile or link is pointed at: on
// the photo, with `group` on what's pressed and the overflow hidden by the
// photo's box. `motion-safe:`, since the rule for less motion in globals.css
// only makes a change instant, and the photo would still jump.
export const photoGrow = "transition-transform duration-700 motion-safe:group-hover:scale-[1.02]";
