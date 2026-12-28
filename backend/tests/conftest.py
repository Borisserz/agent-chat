import os

# Tests inspect files on disk; keep them off any S3 storage configured in the environment.
os.environ["DOCUMENT_STORAGE"] = "local"
