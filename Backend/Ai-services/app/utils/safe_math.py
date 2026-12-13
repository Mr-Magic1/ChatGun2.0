import ast
import operator

OPERATORS = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod,
    ast.Pow: operator.pow,
    ast.USub: operator.neg,
    ast.UAdd: operator.pos,
}
LIMIT = 10**100


def evaluate(expression: str) -> int | float:
    if len(expression) > 200:
        raise ValueError("Expression too long")

    def walk(node):
        if isinstance(node, ast.Constant) and type(node.value) in (int, float):
            value = node.value
        elif isinstance(node, ast.UnaryOp) and type(node.op) in OPERATORS:
            value = OPERATORS[type(node.op)](walk(node.operand))
        elif isinstance(node, ast.BinOp) and type(node.op) in OPERATORS:
            left, right = walk(node.left), walk(node.right)
            if isinstance(node.op, ast.Pow) and abs(right) > 1000:
                raise ValueError("Exponent too large")
            value = OPERATORS[type(node.op)](left, right)
        else:
            raise ValueError("Only arithmetic is allowed")
        if abs(value) > LIMIT:
            raise ValueError("Number too large")
        return value

    return walk(ast.parse(expression, mode="eval").body)
