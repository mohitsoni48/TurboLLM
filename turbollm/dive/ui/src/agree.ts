// The notice before "Do it" is turned on for the first time.
import { api } from "./api.ts";

for (const [id, yes] of [["yes", true], ["no", false]] as const) {
  document.getElementById(id)!.addEventListener("click", () => {
    api.agreeToDoIt(yes).catch((e: unknown) => { document.getElementById("problem")!.textContent = String(e); });
  });
}
