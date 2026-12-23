(function(root,factory){
    if(typeof module==='object'&&module.exports){
        module.exports=factory;
    }else{
        root.PdiWriteFeedback=factory(root);
    }
})(typeof window!=='undefined'?window:globalThis,function(root){
    'use strict';

    const pending=new Map();
    const doc=root.document;

    function render(){
        if(!doc)return;

        let box=doc.getElementById('pdi-write-feedback');

        if(!box&&pending.size){
            const style=doc.createElement('style');

            style.textContent=`
#pdi-write-feedback {
    position: fixed;
    right: 16px;
    bottom: 16px;
    z-index: 2147483647;
    display: flex;
    align-items: center;
    gap: 10px;
    max-width: calc(100vw - 32px);
    padding: 12px 16px;
    background: #24364e;
    color: white;
    border-radius: 7px;
    font: 13px system-ui, sans-serif;
    box-shadow: 0 3px 14px #0003;
    pointer-events: none;
}

#pdi-write-feedback[hidden] {
    display: none !important;
}

#pdi-write-feedback::before,
button[data-pdi-writing="true"]::before {
    content: "";
    display: inline-block;
    width: 14px;
    height: 14px;
    flex-shrink: 0;
    border: 2px solid currentColor;
    border-right-color: transparent;
    border-radius: 50%;
    animation: pdi-write-spin 0.8s linear infinite;
}

button[data-pdi-writing="true"]::before {
    vertical-align: middle;
    margin-right: 6px;
}

@keyframes pdi-write-spin {
    to { transform: rotate(360deg); }
}
`;

            doc.head.appendChild(style);

            box=doc.createElement('div');
            box.id='pdi-write-feedback';
            box.setAttribute('role','status');
            box.setAttribute('aria-live','polite');
            doc.body.appendChild(box);
        }

        if(!box)return;

        box.hidden=!pending.size;

        if(pending.size){
            box.textContent=[...pending.values()]
                .map(item=>item.message)
                .join(' · ')+'… Please wait.';
        }
    }

    function run(key,message,task,button=null){
        if(pending.has(key)){
            return pending.get(key).promise;
        }

        const item={message,button};

        if(button){
            item.previousBusy=button.getAttribute('aria-busy');
            button.setAttribute('aria-busy','true');
            button.setAttribute('data-pdi-writing','true');
        }

        item.promise=new Promise(
            resolve=>root.setTimeout(resolve,0)
        ).then(task).finally(()=>{
            pending.delete(key);

            if(button){
                button.removeAttribute('data-pdi-writing');

                if(item.previousBusy===null){
                    button.removeAttribute('aria-busy');
                }else{
                    button.setAttribute('aria-busy',item.previousBusy);
                }
            }

            render();
        });

        pending.set(key,item);
        render();

        return item.promise;
    }

    return {run};
});
