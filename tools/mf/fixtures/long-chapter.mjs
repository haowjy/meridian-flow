const count = Number(process.argv[2]);
if (![300, 1000].includes(count)) throw new Error("Expected 300 or 1000 paragraphs");
const path = "manuscript/Long Chapter";
const work = "Long Revision";
const lines = Array.from(
  { length: count },
  (_, i) =>
    `At milestone ${i + 1} the river turned east. The lanterns on the bank were still burning, though the sun was already high above the pass.`,
);
const changes = count === 300 ? 20 : 60;
const edits = Array.from({ length: changes }, (_, i) => {
  const oldText = lines[Math.floor((i * count) / changes)];
  return { oldText, newText: oldText.replace("east", "west") };
});
console.log(
  JSON.stringify({
    overwrite: true,
    works: [work],
    docs: [{ uri: path, text: lines.join("\n\n") }],
    threads: [
      {
        title: "Long revision",
        work,
        writeMode: "draft",
        messages: [
          {
            text: "Reverse the bends.",
            mock: [
              { toolCalls: [{ name: "read", args: { path } }] },
              { toolCalls: [{ name: "edit", args: { path, edits } }] },
              { text: "Revised." },
            ],
          },
        ],
      },
    ],
  }),
);
