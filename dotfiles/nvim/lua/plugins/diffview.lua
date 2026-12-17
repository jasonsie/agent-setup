-- VS Code-style side-by-side git diff and file history.
-- Keys avoid LazyVim's <leader>gd (hunk picker) and <leader>gh* (hunk actions).
return {
  {
    "sindrets/diffview.nvim",
    cmd = { "DiffviewOpen", "DiffviewClose", "DiffviewFileHistory" },
    keys = {
      { "<leader>gv", "<cmd>DiffviewOpen<cr>", desc = "Diff View (working tree)" },
      { "<leader>gV", "<cmd>DiffviewFileHistory %<cr>", desc = "File History (current file)" },
      { "<leader>gq", "<cmd>DiffviewClose<cr>", desc = "Close Diff View" },
    },
  },
}
