# Tree convergence across tabs

Run `./mf seed tools/mf/fixtures/tree-sidebar.json`; bind an editor link to Third, then move or delete its folder offline in one tab while another edits it. Reconnect and compare both tabs and a fresh profile. A folder delete must land once and not strand the open descendant.
