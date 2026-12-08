declare namespace dat {
    interface GUIParams {
        width?: number;
    }

    interface GUIController {
        domElement: HTMLElement;
        __li: HTMLLIElement;
        name(name: string): GUIController;
        step(value: number): GUIController;
        listen(): GUIController;
        onChange(fn: (value: unknown) => void): GUIController;
        onFinishChange(fn: (value: unknown) => void): GUIController;
    }

    class GUI {
        constructor(params?: GUIParams);
        add<T extends object, K extends keyof T>(
            object: T,
            property: K,
            items: Record<string, unknown> | readonly unknown[]
        ): GUIController;
        add<T extends object, K extends keyof T>(
            object: T,
            property: K,
            min?: number,
            max?: number,
            step?: number
        ): GUIController;
        addColor<T extends object, K extends keyof T>(object: T, property: K): GUIController;
        addFolder(name: string): GUI;
        close(): void;
    }
}
