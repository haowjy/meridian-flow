# Account recents

- A removal is a document id until a local open of that id. A list can't clear or
  import it. The oldest removal this record actually held may fall off the cap,
  which isn't a list-driven clear. `remove` remembers only ids dropped
  from this record in that call, so unrelated removals don't consume removal capacity.
  Nothing brings it back: there is no card Redo, and a later open adds it again.
- The record stores the document locator, not a second tree. Resolve the current destination when opening it. Trash and purge drop a row;
  a rename updates the existing row without making it more recent.
