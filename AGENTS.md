# Testing conventions

- Group tests by use case using nested `describe` blocks.
- Keep each `it` focused on verifying one specific behavior or outcome.
- Keep `it` blocks short and readable; avoid testing multiple unrelated flows in one test.
- Move shared setup, fixture creation, rendering, navigation, and repeated interactions into `beforeEach` (or `beforeAll` only for immutable setup such as loading a module).
- Prefer small helpers/fixtures over repeating mock RPC responses and inline test data.
- Keep tests independent; each test should start from a fresh setup and not depend on test order or shared mutable state.
- Use descriptive test names that state the expected behavior.
- Run `npm test` and `npm run typecheck` after test changes.

# Development completion

- At the end of development, when the changes are ready for use, run `bb plugin reload thin-factory` and confirm that the plugin and its services are running.
