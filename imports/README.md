# imports/

Drop your raw export archives here — **as-is, no unzipping**:

```
imports/
├── chatgpt-export.zip
└── claude-export.zip
```

The pipeline detects which provider each zip is, so filenames don't matter and
you can include one provider or both.

Everything in this folder is gitignored except this README — your conversation
data never gets committed.
