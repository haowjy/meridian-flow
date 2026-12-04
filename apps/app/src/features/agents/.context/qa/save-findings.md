# Seed grouped Agent Save findings

Copy only `mars.toml` and the agents and skills directories from [writing pack v0.11.0](https://github.com/haowjy/creative-writing-skills/tree/v0.11.0) into `.mars/packages/writing-pack/`<!-- context-ref: ignore --> in the Flow project. Save without dependencies. Repeated warnings count distinct files; follow one file link to check its Notes exclude the other files' findings.

Put `effort: 7` in two files and use `models: [probe-missing, mock-llm-v1]` in a valid third. The first two stay separately marked Not saved. The third saves without a fallback warning, then warns if both models are missing or the offered one has `no-fallback: true`.
