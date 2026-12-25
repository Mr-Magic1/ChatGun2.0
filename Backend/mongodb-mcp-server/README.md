# Local MongoDB MCP Server (with HITL)

A standalone MCP server (`FastMCP("local-mongodb")`) that connects to your local MongoDB instance.

- **Read-only tools**: execute immediately with **no HITL required**.
- **Write/modification tools**: **ALWAYS require Human-in-the-Loop (HITL) approval** before modifying MongoDB, with a full dry-run preview and persistent SQLite audit log (`data/hitl.sqlite`).

## HITL Modes (`HITL_MODE` in `.env`)

1. **`auto` (default)**:
   - If the MCP client supports **native MCP elicitation**, calls `ctx.elicit(...)` to prompt the human directly inside the client UI.
   - If the MCP client does **not** support elicitation, **fails closed** (never writes!) and saves a pending approval token (15-min TTL) in `data/hitl.sqlite`. Approve it from a terminal using `approve_cli.py`.
2. **`elicit`**: requires native MCP elicitation; refuses writes otherwise.
3. **`token`**: always queues writes for out-of-band approval via `approve_cli.py`.

There is **no MCP tool** that can self-approve a pending write—only a human using native elicitation or `approve_cli.py` can approve it.

## Tools

### Read-Only (No HITL)
- `list_databases`
- `list_collections(database?)`
- `get_db_stats(database?)`
- `get_collection_schema(collection, database?, sample_size=50)`
- `get_indexes(collection, database?)`
- `find_documents(collection, filter_json="{}", projection_json?, sort_json?, limit=20, skip=0, database?)`
- `count_documents(collection, filter_json="{}", database?)`
- `distinct_values(collection, field, filter_json="{}", database?)`
- `aggregate_read_only(collection, pipeline_json, limit=50, database?)` *(blocks `$out`, `$merge`, `$function`, `$accumulator`, `$where`)*

### Write / Modify (HITL Required)
- `insert_documents(collection, documents_json, database?)`
- `update_documents(collection, filter_json, update_json, many=False, upsert=False, database?)`
- `delete_documents(collection, filter_json, many=False, database?)`
- `create_collection(collection, database?)`
- `drop_collection(collection, database?)`
- `create_index(collection, keys_json, unique=False, name?, database?)`

### Approval Queue & Audit
- `list_pending_approvals(status="pending", limit=50)` *(read-only)*
- `get_audit_log(limit=25)` *(read-only)*
- `reject_pending_write(approval_id, note="")` *(cancels only; never writes to MongoDB)*
- `execute_approved_write(approval_id)` *(runs only if already approved via `approve_cli.py`; single-use)*

## Terminal Approval CLI

```powershell
python Backend/mongodb-mcp-server/approve_cli.py list
python Backend/mongodb-mcp-server/approve_cli.py show <approval_id>
python Backend/mongodb-mcp-server/approve_cli.py approve <approval_id> --execute
python Backend/mongodb-mcp-server/approve_cli.py reject <approval_id> --note "not needed"
python Backend/mongodb-mcp-server/approve_cli.py audit
```

## MCP Client Config Example

```json
{
  "mcpServers": {
    "local-mongodb": {
      "command": "C:/Users/KAILASH/anaconda3/envs/virtual/python.exe",
      "args": ["C:/Users/KAILASH/Desktop/GIT/ChatGun/Backend/mongodb-mcp-server/server.py"]
    }
  }
}
```
