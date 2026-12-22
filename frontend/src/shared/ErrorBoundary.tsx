import { Component, type ErrorInfo, type ReactNode } from "react";
import styles from "./ErrorBoundary.module.css";

type Props = {
  children: ReactNode;
};

type State = {
  error: Error | null;
};

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[ErrorBoundary]", error, info.componentStack);
  }

  render() {
    if (!this.state.error) {
      return this.props.children;
    }
    return (
      <div role="alert" className={styles.backdrop}>
        <div className={styles.card}>
          <h1 className={styles.title}>Что-то пошло не так</h1>
          <p className={styles.description}>
            Интерфейс столкнулся с неожиданной ошибкой. Данные в локальном хранилище не пострадали.
          </p>
          <details className={styles.details}>
            <summary className={styles.summary}>Технические детали</summary>
            <pre className={styles.pre}>{this.state.error.message}</pre>
          </details>
          <button
            type="button"
            className={styles.reloadBtn}
            onClick={() => window.location.reload()}
          >
            Перезагрузить страницу
          </button>
        </div>
      </div>
    );
  }
}
