// Light that follows the phone. Off until asked for, because it needs the motion sensor,
// and iOS only lets a page ask for that from a press.

import { foilReady, lightAll } from "./foil.js";
import { reducedMotion } from "./ui.js";
import { REST, leash, phoneLight } from "./light.js";
                                              

const KEY = "tc_tilt";
                                                            
const sensor = () => window.DeviceOrientationEvent                                 ;

let on = false, zero              = null, last = 0, was        = REST;

/** Browsers hand out motion only over HTTPS. Without a real GPU there is no foil to light. */
export const canTilt = () => isSecureContext && !!sensor() && matchMedia("(pointer: coarse)").matches && !reducedMotion() && foilReady();
export const isTilting = () => on;

function read(e                        ) {
  if (e.beta === null || e.gamma === null || document.hidden) return;
  on = true;
  zero = leash(e.beta, e.gamma, zero ?? { beta: e.beta, gamma: e.gamma });
  if (e.timeStamp - last < 33) return;                    // 30 a second is plenty for foil
  const light = phoneLight(e.beta, e.gamma, zero, screen.orientation?.angle ?? 0);
  if (Math.abs(light.tx - was.tx) + Math.abs(light.ty - was.ty) < 0.007) return;   // held still
  last = e.timeStamp; was = light;
  lightAll(light);
}

export function stopTilt() {
  on = false; zero = null; was = REST;
  localStorage.removeItem(KEY);
  removeEventListener("deviceorientation", read);
  lightAll(REST);
}

/** Resolves to a problem to show, or nothing if the light is following. */
export async function startTilt()                         {
  try {
    const answer = await sensor()?.requestPermission?.();
    if (answer && answer !== "granted") return "YOUR PHONE SAID NO. ALLOW MOTION FOR THIS SITE IN ITS SETTINGS.";
  } catch { return "YOUR PHONE DID NOT ALLOW IT."; }
  addEventListener("deviceorientation", read);
  // a phone with its sensors switched off fires nothing, or one empty reading
  await new Promise(r => setTimeout(r, 900));
  if (!on) { stopTilt(); return "NO MOTION SENSOR ANSWERED."; }
  localStorage.setItem(KEY, "1");
}

/** Pick up where the last visit left off, by listening. Where the phone wants asking again
 *  (iOS) nothing arrives, and the Setup sheet offers it afresh. */
export function resumeTilt() {
  if (localStorage.getItem(KEY) && canTilt()) addEventListener("deviceorientation", read);
}
