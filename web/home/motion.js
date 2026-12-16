export const bound=x=>Math.min(1,Math.max(0,x));
export const FLIGHT_END=.90;
export const smooth=(a,b,x)=>{const u=bound((x-a)/(b-a));return u*u*(3-2*u)};
