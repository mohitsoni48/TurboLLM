# llama.cpp patches (emergency use only)

Every llama.cpp build takes its source from the fork `mohitsoni48/TurboLLM-Android-Llama` at a pinned
commit, with no patch files (ADR-498). Fixes belong in the fork.

This folder keeps the patch mechanism alive for the rare emergency fix that cannot wait for a fork commit:
list a patch file name in `patches` of `turbollm/core/crates/turbollm-engine-llama/llama-source.json` and of
the Android `pin.json` files, and it is applied with `git apply` on top of the pinned commit, in list order.
Normally the lists are empty and this folder holds only this README.

CI hashes this folder into the llama.cpp source cache key and the Android engine release name, so a patch
added here changes both.
