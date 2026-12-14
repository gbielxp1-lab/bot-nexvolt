export class OutOfStockError extends Error {
  constructor() {
    super("Estoque esgotado para esta variacao.");
    this.name = "OutOfStockError";
  }
}

export class SalesPausedError extends Error {
  constructor() {
    super("As vendas estao pausadas no momento.");
    this.name = "SalesPausedError";
  }
}

export class PaymentConfigError extends Error {
  constructor(message = "Pagamento nao configurado. O administrador precisa configurar o Mercado Pago.") {
    super(message);
    this.name = "PaymentConfigError";
  }
}
