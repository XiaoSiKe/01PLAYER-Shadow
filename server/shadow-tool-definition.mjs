import { ToolArgsError, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools';

// DSH's defineTool uses an open parameter object. Player tools require closed schemas.
export function shadowJsonTool(name, description, parameters, execute) {
  return {
    name,
    description,
    parameters,
    output: {
      schema: {},
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, call) {
      call.signal.throwIfAborted();
      const issues = validateJsonSchemaValue(parameters, args);
      if (issues.length) throw new ToolArgsError(issues);
      return execute(args);
    },
  };
}
