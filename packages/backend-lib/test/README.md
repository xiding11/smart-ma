# Test Directory

This directory contains various test files for the StarRocks migration project.

## Test Categories

### 🧪 Manual Integration Tests
These are Node.js scripts for manual testing of StarRocks functionality:

- **`integration-basic.js`** - Basic StarRocks connection and data insertion tests
- **`integration-comprehensive.js`** - Comprehensive end-to-end functionality tests  
- **`user-properties-manual.js`** - Manual testing of user properties operations
- **`analysis-functions.js`** - Analysis module function testing
- **`segments-manual.js`** - Segment operations manual testing
- **`modules-status.js`** - Module migration status checker
- **`starrocks-connection.js`** - StarRocks connection and table creation tests

### 🔧 Unit Tests (TypeScript)
Jest-based unit tests:

- **`starrocks-compatibility.test.ts`** - StarRocks compatibility layer tests
- **`test-compute-properties-functions.ts`** - Computed properties testing
- **`test-clickhouse-compatibility.ts`** - ClickHouse compatibility layer tests

### ⚙️ Test Infrastructure
Test setup and utilities:

- **`setup.ts`** - Jest test setup
- **`globalSetup.ts`** - Global test environment setup  
- **`globalTeardown.ts`** - Global test cleanup
- **`testHelpers.ts`** - Test utility functions
- **`testEvents.ts`** - Test event data
- **`computeProperties.ts`** - Computed properties test utilities
- **`temporal.ts`** - Temporal workflow testing
- **`kafkaSkaffold.ts`** - Kafka testing utilities
- **`factories/`** - Test data factories

## Running Tests

### Manual Tests
```bash
# Run individual manual tests
node test/integration-basic.js
node test/user-properties-manual.js
node test/analysis-functions.js
```

### Unit Tests  
```bash
# Run Jest tests
npm test
npx jest test/starrocks-compatibility.test.ts
```

### Full Test Suite
```bash
# Run all tests
npm test
```

## Notes

- Manual test files require StarRocks to be running (Docker container)
- Unit tests use Jest and require proper TypeScript compilation
- All tests are designed to work with the StarRocks migration architecture
