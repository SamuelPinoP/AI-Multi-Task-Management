import { goingTo } from "@/lib/kept-pages";

/** Next.js calls this in the browser each time a link, the router or Back starts to open a page (#777). */
export const onRouterTransitionStart = goingTo;
